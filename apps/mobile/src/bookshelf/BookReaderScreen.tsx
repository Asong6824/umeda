import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import * as Sharing from 'expo-sharing';
import { StatusBar } from 'expo-status-bar';
import { Stack, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import {
  Bookmark,
  BookOpen,
  Highlighter,
  List,
  MoreHorizontal,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react-native';
import { Text } from '@/components/AppText';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import {
  bookReaderCanvasPalettes,
  fontWeight,
  iconSize,
  iconStroke,
  lineHeight,
  radius,
  spacing,
  ThemeOverrideProvider,
  typeScale,
  useTheme,
  useThemedStyles,
  type ThemeColors,
} from '@/theme';
import {
  NativeEpubReaderView,
  NativePdfReaderView,
  nativeBookReaderAvailable,
  type NativeSearchResult,
  type NativeTocItem,
} from '../../modules/umeda-book-reader/src';
import type { ShelfBook } from '../../../../packages/kos-workbench/src/bookshelf/model';
import type { LibraryService } from '../../../../packages/kos-workbench/src/library/service';
import { readerIdentity, restoreReaderContext } from '../../../../packages/kos-workbench/src/reader/identity';
import { mergeReadingStates, type ReadingState } from '../../../../packages/kos-workbench/src/reader/state';
import type {
  ReaderAnchor,
  ReaderAnnotation,
  ReaderAnnotationColor,
} from '../../../../packages/kos-workbench/src/reader/model';
import { CardRepository } from '../../../../packages/kos-workbench/src/cards/repository';
import { uniqueId } from '../../../../packages/kos-workbench/src/library/ports';
import { formatBytes } from '../../../../packages/kos-workbench/src/ui/formatBytes';
import type { ActiveDownloadState } from './bookStorage';
import { resolveEffectiveReaderTheme, useBookReaderPrefs } from './readerPrefs';
import {
  ReaderAnnotationsSheet,
  ReaderAppearanceSheet,
  ReaderCompanionAiSheet,
  ReaderNoteEditorSheet,
  ReaderSearchSheet,
  ReaderTocSheet,
  highlightSwatchColor,
} from './BookReaderSheets';

interface ActiveSelection {
  text: string;
  location: string;
  positionLabel: string;
  anchor: ReaderAnchor;
}

export interface BookReaderScreenProps {
  book: ShelfBook;
  library: LibraryService;
  localPath: string | null;
  downloadState: ActiveDownloadState | null;
  ensureDownloaded: (book: ShelfBook, autoPin?: boolean) => Promise<{ localPath: string; localUri: string }>;
  onCancelDownload: (hash: string) => Promise<void>;
  onRemoveLocalCopy: (book: ShelfBook) => Promise<void>;
  onDeleteBook?: (book: ShelfBook) => Promise<void>;
  onClose: () => void;
}

export function BookReaderScreen(props: BookReaderScreenProps) {
  const { mode: appMode } = useTheme();
  const { prefs, updatePrefs } = useBookReaderPrefs();
  const effectiveTheme = resolveEffectiveReaderTheme(prefs.theme, appMode);
  const canvasPalette = bookReaderCanvasPalettes[effectiveTheme];

  return (
    <ThemeOverrideProvider mode={canvasPalette.chromeMode}>
      <BookReaderScreenContent
        {...props}
        prefs={prefs}
        updatePrefs={updatePrefs}
        effectiveTheme={effectiveTheme}
        canvasBackground={canvasPalette.background}
        chromeMode={canvasPalette.chromeMode}
      />
    </ThemeOverrideProvider>
  );
}

function BookReaderScreenContent({
  book,
  library,
  localPath,
  downloadState,
  ensureDownloaded,
  onCancelDownload,
  onRemoveLocalCopy,
  onDeleteBook,
  onClose,
  prefs,
  updatePrefs,
  effectiveTheme,
  canvasBackground,
  chromeMode,
}: BookReaderScreenProps & {
  prefs: ReturnType<typeof useBookReaderPrefs>['prefs'];
  updatePrefs: ReturnType<typeof useBookReaderPrefs>['updatePrefs'];
  effectiveTheme: ReturnType<typeof resolveEffectiveReaderTheme>;
  canvasBackground: string;
  chromeMode: 'light' | 'dark';
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useAdaptiveWindow();
  const { colors, mode } = useTheme();
  const styles = useThemedStyles(makeStyles);

  const isWide = width >= 768;
  const ambientTitle = useMemo(() => book.title.replace(/\.(pdf|epub)$/i, ''), [book.title]);

  const [resolvedPath, setResolvedPath] = useState<string | null>(localPath);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [hudVisible, setHudVisible] = useState(false);
  const [toc, setToc] = useState<NativeTocItem[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [chapterCount, setChapterCount] = useState(0);
  const [currentChapter, setCurrentChapter] = useState(0);
  const [positionLabel, setPositionLabel] = useState('');
  const [progress, setProgress] = useState<number>(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const [initialLocation, setInitialLocation] = useState<string | null>(null);
  const [contextReady, setContextReady] = useState(false);

  const [activeSheet, setActiveSheet] = useState<'toc' | 'search' | 'notes' | 'appearance' | 'noteEditor' | 'ai' | null>(null);
  const [selection, setSelection] = useState<ActiveSelection | null>(null);
  const [editingQuote, setEditingQuote] = useState<{ selection: ActiveSelection; existing?: ReaderAnnotation } | null>(null);
  const [aiContext, setAiContext] = useState<{ quote: string; positionLabel: string } | null>(null);
  const [savingExcerpt, setSavingExcerpt] = useState(false);
  const [toast, setToast] = useState('');

  const [pdfGoTo, setPdfGoTo] = useState<{ page: number; requestId: number } | null>(null);
  const [epubGoTo, setEpubGoTo] = useState<{ target: string; requestId: number } | null>(null);
  const [searchReq, setSearchReq] = useState<{ query: string; requestId: number } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<NativeSearchResult[]>([]);
  const [clearSelId, setClearSelId] = useState(0);

  const identity = useMemo(() => readerIdentity(book.vaultId, book.file), [book.vaultId, book.file]);
  const [record, setRecord] = useState<ReadingState>({
    version: 1,
    path: book.file.path,
    documentId: book.file.documentId,
    documentHash: book.file.hash,
    annotations: [],
    deleted: {},
  });
  const recordRef = useRef(record);
  recordRef.current = record;
  const recordRevisionRef = useRef(0);
  const localSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cloudSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reqSeqRef = useRef(1);
  const scrubberWidthRef = useRef(1);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  // Sync external localPath prop into state.
  useEffect(() => {
    if (localPath) setResolvedPath(localPath);
  }, [localPath]);

  // Ensure the book is downloaded as a single immutable file immediately.
  const triggerDownload = useCallback(() => {
    setDownloadError(null);
    void ensureDownloaded(book, true)
      .then((res) => setResolvedPath(res.localPath))
      .catch((err) => {
        const msg = err instanceof Error ? err.message : '';
        if (msg !== 'BOOK_DOWNLOAD_CANCELLED') {
          setDownloadError(t('umedaBookshelf.downloadFailed'));
        }
      });
  }, [book, ensureDownloaded, t]);

  useEffect(() => {
    if (!resolvedPath && !downloadError) triggerDownload();
  }, [resolvedPath, downloadError, triggerDownload]);

  // Load cached reading progress + annotations instantly, then merge remote updates in background.
  useEffect(() => {
    let alive = true;
    const files = library.files(book.vaultId);
    const readingFile = files.find((item) => item.path === identity.readingPath);
    recordRevisionRef.current = readingFile?.revision ?? 0;

    void restoreReaderContext(library, book.vaultId, book.file, files, { remote: false, drafts: false })
      .then(({ record: localRec }) => {
        if (!alive) return;
        if (localRec?.version === 1) {
          recordRef.current = localRec;
          setRecord(localRec);
          setInitialLocation(localRec.progress?.location ?? '');
          if (localRec.progress?.progress != null) setProgress(localRec.progress.progress);
        } else {
          setInitialLocation('');
        }
        setContextReady(true);
      })
      .catch(() => {
        if (alive) {
          setInitialLocation('');
          setContextReady(true);
        }
      });

    void restoreReaderContext(library, book.vaultId, book.file, files, { remote: true, drafts: false })
      .then(({ record: remoteRec }) => {
        if (!alive || !remoteRec) return;
        const merged = mergeReadingStates(JSON.stringify(recordRef.current), JSON.stringify(remoteRec));
        if (!merged) return;
        const next = JSON.parse(merged) as ReadingState;
        recordRef.current = next;
        setRecord(next);
      })
      .catch(() => undefined);

    return () => { alive = false; };
  }, [book.vaultId, book.file, identity.readingPath, library]);

  const flushRecord = useCallback(async (next: ReadingState, cloud: boolean) => {
    await library.savePreference(identity.recordKey, next).catch(() => undefined);
    if (cloud) {
      const files = library.files(book.vaultId);
      const readingFile = files.find((item) => item.path === identity.readingPath);
      const rev = readingFile?.revision ?? recordRevisionRef.current;
      await library.saveText(book.vaultId, identity.readingPath, JSON.stringify(next, null, 2), rev).catch(() => undefined);
    }
  }, [book.vaultId, identity.recordKey, identity.readingPath, library]);

  const persistRecord = useCallback((next: ReadingState, immediateCloud = false) => {
    recordRef.current = next;
    setRecord(next);
    if (localSaveTimer.current) clearTimeout(localSaveTimer.current);
    if (cloudSaveTimer.current) clearTimeout(cloudSaveTimer.current);
    if (immediateCloud) {
      void flushRecord(next, true);
    } else {
      localSaveTimer.current = setTimeout(() => { void flushRecord(recordRef.current, false); }, 300);
      cloudSaveTimer.current = setTimeout(() => { void flushRecord(recordRef.current, true); }, 8_000);
    }
  }, [flushRecord]);

  // Flush reading state on close/unmount.
  useEffect(() => {
    return () => {
      if (localSaveTimer.current) clearTimeout(localSaveTimer.current);
      if (cloudSaveTimer.current) clearTimeout(cloudSaveTimer.current);
      if (recordRef.current.progress || recordRef.current.annotations.length) {
        void flushRecord(recordRef.current, true);
      }
    };
  }, [flushRecord]);

  const handleClose = useCallback(() => {
    if (activeSheet) {
      setActiveSheet(null);
      return;
    }
    if (recordRef.current.progress || recordRef.current.annotations.length) {
      void flushRecord(recordRef.current, true);
    }
    onClose();
  }, [activeSheet, flushRecord, onClose]);

  const annotationsJson = useMemo(() => JSON.stringify(record.annotations), [record.annotations]);

  const initialPdfPage = useMemo(() => {
    if (!initialLocation) return 1;
    const match = /^page:(\d+)$/.exec(initialLocation);
    return match ? Math.max(1, Number(match[1])) : 1;
  }, [initialLocation]);

  const jumpToLocation = useCallback((target: string, page?: number) => {
    const requestId = ++reqSeqRef.current;
    if (book.format === 'pdf') {
      const targetPage = page ?? (Number.parseInt(target.replace(/^page:/, ''), 10) || 1);
      setPdfGoTo({ page: Math.max(1, targetPage), requestId });
    } else {
      setEpubGoTo({ target, requestId });
    }
    setHudVisible(false);
  }, [book.format]);

  const handleSaveHighlight = useCallback((sel: ActiveSelection, color: ReaderAnnotationColor, noteText = '', existingId?: string) => {
    const now = new Date().toISOString();
    let nextAnnotations: ReaderAnnotation[];
    if (existingId) {
      nextAnnotations = recordRef.current.annotations.map((ann) => (
        ann.id === existingId ? { ...ann, color, note: noteText, updatedAt: now } : ann
      ));
    } else {
      const created: ReaderAnnotation = {
        id: uniqueId(),
        sourcePath: book.file.path,
        documentPath: book.file.path,
        extractPath: '',
        kind: book.format,
        location: sel.location,
        positionLabel: sel.positionLabel,
        text: sel.text,
        note: noteText,
        color,
        anchor: sel.anchor,
        createdAt: now,
        updatedAt: now,
      };
      nextAnnotations = [...recordRef.current.annotations, created];
    }
    persistRecord({ ...recordRef.current, annotations: nextAnnotations }, true);
    setSelection(null);
    setClearSelId((n) => n + 1);
    showToast(noteText ? t('umedaBookshelf.noteSaved') : t('umedaBookshelf.highlightSaved'));
  }, [book.file.path, book.format, persistRecord, showToast, t]);

  const handleDeleteAnnotation = useCallback((annotationId: string) => {
    const next: ReadingState = {
      ...recordRef.current,
      annotations: recordRef.current.annotations.filter((ann) => ann.id !== annotationId),
      deleted: { ...recordRef.current.deleted, [annotationId]: new Date().toISOString() },
    };
    persistRecord(next, true);
    showToast(t('umedaBookshelf.annotationDeleted'));
  }, [persistRecord, showToast, t]);

  const handleExportExcerpt = useCallback(async (quoteText: string, posLabel: string, loc: string, noteText = '', annotationId?: string) => {
    setSavingExcerpt(true);
    try {
      const repo = new CardRepository(library, book.vaultId);
      await repo.saveExcerpt(book.file, quoteText, loc, posLabel, noteText, annotationId);
      showToast(t('umedaBookshelf.excerptSavedToKos'));
    } catch {
      showToast(t('umedaBookshelf.excerptSaveFailed'));
    } finally {
      setSavingExcerpt(false);
    }
  }, [book.file, book.vaultId, library, showToast, t]);

  const handleAskAgent = useCallback((quoteText: string, posLabel: string, question: string) => {
    const prompt = [
      `我正在阅读《${ambientTitle}》（${posLabel || positionLabel || book.format.toUpperCase()}）：`,
      '',
      ...quoteText.split('\n').map((line) => `> ${line}`),
      '',
      question,
    ].join('\n');
    setActiveSheet(null);
    setSelection(null);
    setClearSelId((n) => n + 1);
    router.push({ pathname: '/sessions/new', params: { draft: prompt } });
  }, [ambientTitle, book.format, positionLabel, router]);

  const openMoreMenu = useCallback(async () => {
    const items = [
      ...(resolvedPath ? [{ key: 'share', label: t('umedaBookshelf.shareOriginalFile') }] : []),
      ...(resolvedPath ? [{ key: 'removeLocal', label: t('umedaBookshelf.removeLocalCopy') }] : []),
      ...(onDeleteBook ? [{ key: 'delete', label: t('umedaBookshelf.moveToTrash') }] : []),
    ];
    if (!items.length) return;
    const choice = await showActionMenu({
      title: ambientTitle,
      cancelLabel: t('shared.cancel'),
      items,
      userInterfaceStyle: mode,
    });
    if (choice.kind !== 'action') return;
    if (choice.key === 'share' && resolvedPath) {
      const uri = resolvedPath.startsWith('file://') ? resolvedPath : `file://${resolvedPath}`;
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(uri);
      }
    } else if (choice.key === 'removeLocal') {
      await onRemoveLocalCopy(book);
      onClose();
    } else if (choice.key === 'delete' && onDeleteBook) {
      Alert.alert(
        t('umedaBookshelf.deleteBookConfirmTitle'),
        t('umedaBookshelf.deleteBookConfirmMessage', { title: ambientTitle }),
        [
          { text: t('shared.cancel'), style: 'cancel' },
          {
            text: t('umedaBookshelf.moveToTrash'),
            style: 'destructive',
            onPress: () => {
              void onDeleteBook(book).then(onClose);
            },
          },
        ],
      );
    }
  }, [ambientTitle, book, mode, onClose, onDeleteBook, onRemoveLocalCopy, resolvedPath, t]);

  const handleScrubPress = useCallback((locationX: number) => {
    const ratio = Math.max(0, Math.min(1, locationX / Math.max(1, scrubberWidthRef.current)));
    if (book.format === 'pdf' && pageCount > 0) {
      const targetPage = Math.max(1, Math.min(pageCount, Math.round(ratio * (pageCount - 1)) + 1));
      jumpToLocation(`page:${targetPage}`, targetPage);
    } else if (book.format === 'epub' && chapterCount > 0) {
      const targetChap = Math.max(0, Math.min(chapterCount - 1, Math.round(ratio * (chapterCount - 1))));
      jumpToLocation(`chapter:${targetChap}`);
    }
  }, [book.format, chapterCount, jumpToLocation, pageCount]);

  const pct = Math.round(progress * 100);
  const swipeEdgeWidth = (book.format === 'pdf' && (isZoomed || prefs.pdfDisplayMode !== 'continuous'))
    || (book.format === 'epub' && prefs.epubLayoutMode === 'paginated')
    ? 28
    : undefined;

  return (
    <SwipeBackContainer
      enabled={!activeSheet}
      edgeWidth={swipeEdgeWidth}
      onSwipeBack={handleClose}
      testID="bookshelf.nativeReader.swipeBack"
    >
      <View style={[styles.root, { backgroundColor: canvasBackground }]}>
        <Stack.Screen
          options={{
            gestureEnabled: false,
            ...(Platform.OS === 'ios'
              ? { statusBarStyle: chromeMode === 'dark' ? 'light' : 'dark' }
              : null),
          }}
        />
        {Platform.OS !== 'ios' && <StatusBar style={chromeMode === 'dark' ? 'light' : 'dark'} />}
        {/* Theme-linked top ambient strip — always matches active PDF/EPUB paper color */}
        <View style={[styles.ambientTop, { backgroundColor: canvasBackground, paddingTop: insets.top + spacing.xs }]}>
          <Text numberOfLines={1} style={[styles.ambientText, hudVisible && styles.ambientHidden]}>
            {ambientTitle}
          </Text>
        </View>

        {/* Main reading viewport */}
        <View style={styles.readerStage}>
          {!resolvedPath || !contextReady ? (
            <View style={styles.loadingCardWrap}>
              <View style={styles.loadingCard}>
                <Text numberOfLines={2} style={styles.loadingTitle}>{ambientTitle}</Text>
                {downloadError ? (
                  <>
                    <Text style={styles.loadingSub}>{downloadError}</Text>
                    <View style={styles.loadingBtnRow}>
                      <Pressable onPress={triggerDownload} style={styles.retryBtn}>
                        <Text style={styles.retryBtnText}>{t('umedaWork.retry')}</Text>
                      </Pressable>
                      <Pressable onPress={onClose} style={styles.cancelBtn}>
                        <Text style={styles.cancelBtnText}>{t('shared.close')}</Text>
                      </Pressable>
                    </View>
                  </>
                ) : (
                  <>
                    <ActivityIndicator color={colors.textSecondary} />
                    {downloadState ? (
                      <>
                        <View style={styles.downloadTrack}>
                          <View style={[styles.downloadFill, { width: `${Math.round(downloadState.progress * 100)}%` }]} />
                        </View>
                        <Text style={styles.loadingSub}>
                          {t('umedaBookshelf.downloadingProgress', {
                            pct: Math.round(downloadState.progress * 100),
                            loaded: formatBytes(downloadState.bytesWritten),
                            total: formatBytes(downloadState.totalBytes || book.file.size),
                          })}
                        </Text>
                        <Pressable
                          onPress={() => {
                            if (book.file.hash) void onCancelDownload(book.file.hash);
                            onClose();
                          }}
                          style={styles.cancelBtn}
                        >
                          <Text style={styles.cancelBtnText}>{t('shared.cancel')}</Text>
                        </Pressable>
                      </>
                    ) : (
                      <Text style={styles.loadingSub}>{t('umedaBookshelf.openingBook')}</Text>
                    )}
                  </>
                )}
              </View>
            </View>
          ) : book.format === 'pdf' && NativePdfReaderView && nativeBookReaderAvailable ? (
            <NativePdfReaderView
              style={styles.nativeView}
              filePath={resolvedPath}
              initialPage={initialPdfPage}
              displayMode={prefs.pdfDisplayMode}
              theme={effectiveTheme}
              annotationsJson={annotationsJson}
              goToRequest={pdfGoTo}
              searchRequest={searchReq}
              clearSelectionRequestId={clearSelId}
              onDocumentLoaded={({ nativeEvent }) => {
                setPageCount(nativeEvent.pageCount);
                setToc(nativeEvent.toc ?? []);
              }}
              onPageChanged={({ nativeEvent }) => {
                setCurrentPage(nativeEvent.page);
                setPageCount(nativeEvent.pageCount);
                setPositionLabel(nativeEvent.positionLabel);
                setProgress(nativeEvent.progress);
                setIsZoomed(nativeEvent.isZoomed);
                persistRecord({
                  ...recordRef.current,
                  progress: {
                    kind: 'pdf',
                    location: nativeEvent.location,
                    progress: nativeEvent.progress,
                    updatedAt: new Date().toISOString(),
                  },
                });
              }}
              onTap={() => setHudVisible((v) => !v)}
              onScrollActivity={() => setHudVisible(false)}
              onSelectionChanged={({ nativeEvent }) => {
                if (!nativeEvent.text) {
                  setSelection(null);
                  return;
                }
                const page = nativeEvent.page ?? currentPage;
                setSelection({
                  text: nativeEvent.text,
                  location: nativeEvent.location ?? `page:${page}`,
                  positionLabel: nativeEvent.positionLabel ?? t('umedaBookshelf.pageLabel', { page }),
                  anchor: {
                    format: 'pdf',
                    page,
                    rects: nativeEvent.rects ?? [],
                    quote: nativeEvent.text,
                  },
                });
                setHudVisible(false);
              }}
              onAnnotationTap={({ nativeEvent }) => {
                const found = recordRef.current.annotations.find((a) => a.id === nativeEvent.annotationId);
                if (found) {
                  setEditingQuote({
                    selection: {
                      text: found.text,
                      location: found.location,
                      positionLabel: found.positionLabel,
                      anchor: found.anchor,
                    },
                    existing: found,
                  });
                  setActiveSheet('noteEditor');
                }
              }}
              onSearchResults={({ nativeEvent }) => {
                setSearching(false);
                setSearchResults(nativeEvent.results ?? []);
              }}
              onError={() => {
                setDownloadError(t('umedaBookshelf.openFailed'));
                setResolvedPath(null);
              }}
            />
          ) : book.format === 'epub' && NativeEpubReaderView && nativeBookReaderAvailable ? (
            <NativeEpubReaderView
              style={styles.nativeView}
              filePath={resolvedPath}
              initialLocation={initialLocation ?? ''}
              layoutMode={prefs.epubLayoutMode}
              theme={effectiveTheme}
              fontFamily={prefs.epubFontFamily}
              fontSize={prefs.epubFontSize}
              lineHeight={prefs.epubLineHeight}
              annotationsJson={annotationsJson}
              goToRequest={epubGoTo}
              searchRequest={searchReq}
              clearSelectionRequestId={clearSelId}
              onDocumentLoaded={({ nativeEvent }) => {
                setChapterCount(nativeEvent.chapterCount);
                setToc(nativeEvent.toc ?? []);
              }}
              onLocationChanged={({ nativeEvent }) => {
                setCurrentChapter(nativeEvent.chapterIndex);
                setChapterCount(nativeEvent.chapterCount);
                setPositionLabel(nativeEvent.positionLabel);
                setProgress(nativeEvent.progress);
                persistRecord({
                  ...recordRef.current,
                  progress: {
                    kind: 'epub',
                    location: nativeEvent.location,
                    progress: nativeEvent.progress,
                    updatedAt: new Date().toISOString(),
                  },
                });
              }}
              onTap={() => setHudVisible((v) => !v)}
              onScrollActivity={() => setHudVisible(false)}
              onSelectionChanged={({ nativeEvent }) => {
                if (!nativeEvent.text) {
                  setSelection(null);
                  return;
                }
                const loc = nativeEvent.location ?? `chapter:${currentChapter}`;
                setSelection({
                  text: nativeEvent.text,
                  location: loc,
                  positionLabel: nativeEvent.positionLabel ?? '',
                  anchor: {
                    format: 'epub',
                    cfiRange: nativeEvent.cfiRange ?? loc,
                    quote: nativeEvent.text,
                  },
                });
                setHudVisible(false);
              }}
              onAnnotationTap={({ nativeEvent }) => {
                const found = recordRef.current.annotations.find((a) => a.id === nativeEvent.annotationId);
                if (found) {
                  setEditingQuote({
                    selection: {
                      text: found.text,
                      location: found.location,
                      positionLabel: found.positionLabel,
                      anchor: found.anchor,
                    },
                    existing: found,
                  });
                  setActiveSheet('noteEditor');
                }
              }}
              onSearchResults={({ nativeEvent }) => {
                setSearching(false);
                setSearchResults(nativeEvent.results ?? []);
              }}
              onError={() => {
                setDownloadError(t('umedaBookshelf.openFailed'));
                setResolvedPath(null);
              }}
            />
          ) : (
            <View style={styles.loadingCardWrap}>
              <Text style={styles.loadingSub}>{t('umedaBookshelf.nativeReaderUnavailable')}</Text>
            </View>
          )}

          {/* Soft 12pt edge fades dissolve scrolling text cleanly into top/bottom ambient bars */}
          {Boolean(resolvedPath && contextReady) && (
            <>
              <View style={styles.stageFadeTop} pointerEvents="none">
                <Svg width="100%" height="100%" preserveAspectRatio="none">
                  <Defs>
                    <LinearGradient id="readerFadeTop" x1="0" y1="0" x2="0" y2="1">
                      <Stop offset="0" stopColor={canvasBackground} stopOpacity="1" />
                      <Stop offset="1" stopColor={canvasBackground} stopOpacity="0" />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width="100%" height="100%" fill="url(#readerFadeTop)" />
                </Svg>
              </View>
              <View style={styles.stageFadeBottom} pointerEvents="none">
                <Svg width="100%" height="100%" preserveAspectRatio="none">
                  <Defs>
                    <LinearGradient id="readerFadeBottom" x1="0" y1="0" x2="0" y2="1">
                      <Stop offset="0" stopColor={canvasBackground} stopOpacity="0" />
                      <Stop offset="1" stopColor={canvasBackground} stopOpacity="1" />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width="100%" height="100%" fill="url(#readerFadeBottom)" />
                </Svg>
              </View>
            </>
          )}
        </View>

        {/* Theme-linked bottom ambient strip — edge-to-edge match with zero color seam */}
        <View style={[styles.ambientBottom, { backgroundColor: canvasBackground, paddingBottom: Math.max(insets.bottom, spacing.xs) }]}>
          <Text numberOfLines={1} style={[styles.ambientText, hudVisible && styles.ambientHidden]}>
            {positionLabel ? `${positionLabel} · ${pct}%` : '\u00a0'}
          </Text>
        </View>

        {/* Floating Apple-Books-style HUD (Top + Bottom) */}
        {hudVisible && (
          <>
            <View style={[styles.hudTop, { top: insets.top + spacing.xs }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('shared.close')}
                onPress={handleClose}
                style={({ pressed }) => [styles.hudCircleBtn, pressed && styles.pressed]}
              >
                <X color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
              <View style={styles.hudTitleArea}>
                <Text numberOfLines={1} style={styles.hudTitleText}>{ambientTitle}</Text>
                {!!positionLabel && <Text numberOfLines={1} style={styles.hudSubText}>{positionLabel}</Text>}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaBookshelf.moreActions')}
                onPress={() => void openMoreMenu()}
                style={({ pressed }) => [styles.hudCircleBtn, pressed && styles.pressed]}
              >
                <MoreHorizontal color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
            </View>

            <View style={[styles.hudBottom, { bottom: Math.max(insets.bottom, spacing.md) }]}>
              <View style={styles.hudBottomCard}>
                {/* Progress scrubber */}
                <Pressable
                  onLayout={(e) => { scrubberWidthRef.current = e.nativeEvent.layout.width; }}
                  onPress={(e) => handleScrubPress(e.nativeEvent.locationX)}
                  style={styles.scrubberHit}
                >
                  <View style={styles.scrubberTrack}>
                    <View style={[styles.scrubberFill, { width: `${pct}%` }]} />
                  </View>
                </Pressable>
                <View style={styles.hudActionRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaBookshelf.toc')}
                    onPress={() => { setHudVisible(false); setActiveSheet('toc'); }}
                    style={({ pressed }) => [styles.hudActionBtn, pressed && styles.pressed]}
                  >
                    <List color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaBookshelf.searchInBook')}
                    onPress={() => { setHudVisible(false); setActiveSheet('search'); }}
                    style={({ pressed }) => [styles.hudActionBtn, pressed && styles.pressed]}
                  >
                    <Search color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      record.annotations.length > 0
                        ? `${t('umedaBookshelf.annotations')} (${record.annotations.length})`
                        : t('umedaBookshelf.annotations')
                    }
                    onPress={() => { setHudVisible(false); setActiveSheet('notes'); }}
                    style={({ pressed }) => [styles.hudActionBtn, pressed && styles.pressed]}
                  >
                    <View style={styles.hudActionIconRow}>
                      <Bookmark color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                      {record.annotations.length > 0 && (
                        <Text style={styles.hudActionCount}>
                          {record.annotations.length > 99 ? '99+' : record.annotations.length}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('umedaBookshelf.appearanceShort')}
                    onPress={() => { setHudVisible(false); setActiveSheet('appearance'); }}
                    style={({ pressed }) => [styles.hudActionBtn, pressed && styles.pressed]}
                  >
                    <SlidersHorizontal color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
                  </Pressable>
                </View>
              </View>
            </View>
          </>
        )}

        {/* Selection Floating Action Bar */}
        {selection && !activeSheet && (
          <View style={[styles.selectionBarWrap, { bottom: Math.max(insets.bottom, spacing.md) }]}>
            <View style={styles.selectionBar}>
              <View style={styles.selectionSwatches}>
                {(['yellow', 'red', 'blue', 'green'] as const).map((c) => (
                  <Pressable
                    key={c}
                    accessibilityRole="button"
                    accessibilityLabel={`${t('umedaBookshelf.highlight')} ${c}`}
                    onPress={() => handleSaveHighlight(selection, c)}
                    style={[styles.selectionSwatch, { backgroundColor: highlightSwatchColor(colors, c) }]}
                  />
                ))}
              </View>
              <View style={styles.selectionDivider} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaBookshelf.annotate')}
                onPress={() => {
                  setEditingQuote({ selection });
                  setActiveSheet('noteEditor');
                }}
                style={({ pressed }) => [styles.selectionIconAction, pressed && styles.pressed]}
              >
                <Highlighter color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaBookshelf.saveExcerpt')}
                onPress={() => {
                  void handleExportExcerpt(selection.text, selection.positionLabel, selection.location);
                  setSelection(null);
                  setClearSelId((n) => n + 1);
                }}
                style={({ pressed }) => [styles.selectionIconAction, pressed && styles.pressed]}
              >
                <BookOpen color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('umedaBookshelf.askAi')}
                onPress={() => {
                  setAiContext({ quote: selection.text, positionLabel: selection.positionLabel });
                  setActiveSheet('ai');
                }}
                style={({ pressed }) => [styles.selectionAiAction, pressed && styles.pressed]}
              >
                <Sparkles color={colors.ctaText} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                <Text style={styles.selectionAiText}>{t('umedaBookshelf.askAi')}</Text>
              </Pressable>
            </View>
          </View>
        )}

        {!!toast && (
          <View style={[styles.toastWrap, { bottom: Math.max(insets.bottom, spacing.md) + 72 }]} pointerEvents="none">
            <View style={styles.toastPill}>
              <Text style={styles.toastText}>{toast}</Text>
            </View>
          </View>
        )}

        {/* Modal Sheets */}
        <ReaderTocSheet
          visible={activeSheet === 'toc'}
          items={toc}
          onSelect={(item) => jumpToLocation(item.target, item.page)}
          onClose={() => setActiveSheet(null)}
        />
        <ReaderSearchSheet
          visible={activeSheet === 'search'}
          searching={searching}
          results={searchResults}
          onSearch={(q) => {
            setSearching(true);
            setSearchResults([]);
            setSearchReq({ query: q, requestId: ++reqSeqRef.current });
          }}
          onSelect={(res) => jumpToLocation(res.location, res.page)}
          onClose={() => setActiveSheet(null)}
        />
        <ReaderAnnotationsSheet
          visible={activeSheet === 'notes'}
          annotations={record.annotations}
          onJump={(ann) => jumpToLocation(ann.location, ann.anchor.format === 'pdf' ? ann.anchor.page : undefined)}
          onDelete={handleDeleteAnnotation}
          onExportExcerpt={(ann) => void handleExportExcerpt(ann.text, ann.positionLabel, ann.location, ann.note, ann.id)}
          onAskAi={(ann) => {
            setAiContext({ quote: ann.text, positionLabel: ann.positionLabel });
            setActiveSheet('ai');
          }}
          onClose={() => setActiveSheet(null)}
        />
        <ReaderAppearanceSheet
          visible={activeSheet === 'appearance'}
          format={book.format}
          isWide={isWide}
          prefs={prefs}
          onChange={updatePrefs}
          onClose={() => setActiveSheet(null)}
        />
        <ReaderNoteEditorSheet
          visible={activeSheet === 'noteEditor' && !!editingQuote}
          quote={editingQuote?.selection.text ?? ''}
          initialNote={editingQuote?.existing?.note}
          initialColor={editingQuote?.existing?.color}
          onSave={(noteText, color) => {
            if (!editingQuote) return;
            handleSaveHighlight(editingQuote.selection, color, noteText, editingQuote.existing?.id);
            setEditingQuote(null);
          }}
          onClose={() => { setEditingQuote(null); setActiveSheet(null); }}
        />
        <ReaderCompanionAiSheet
          visible={activeSheet === 'ai' && !!aiContext}
          bookTitle={ambientTitle}
          positionLabel={aiContext?.positionLabel ?? positionLabel}
          quote={aiContext?.quote ?? ''}
          savingExcerpt={savingExcerpt}
          onAskAgent={(q) => {
            if (aiContext) handleAskAgent(aiContext.quote, aiContext.positionLabel, q);
          }}
          onSaveToKos={(noteText) => {
            if (!aiContext) return;
            void handleExportExcerpt(aiContext.quote, aiContext.positionLabel, selection?.location ?? `page:${currentPage}`, noteText)
              .then(() => { setActiveSheet(null); setSelection(null); setClearSelId((n) => n + 1); });
          }}
          onClose={() => setActiveSheet(null)}
        />
      </View>
    </SwipeBackContainer>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: c.surface,
  },
  ambientTop: {
    backgroundColor: c.surface,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xs,
    alignItems: 'center',
  },
  ambientBottom: {
    backgroundColor: c.surface,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xs,
    alignItems: 'center',
  },
  ambientText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  ambientHidden: {
    opacity: 0,
  },
  readerStage: {
    flex: 1,
    position: 'relative',
  },
  stageFadeTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 12,
  },
  stageFadeBottom: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 12,
  },
  nativeView: {
    flex: 1,
  },
  loadingCardWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  loadingCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    padding: spacing.xl,
    alignItems: 'center',
    gap: spacing.md,
  },
  loadingTitle: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
    textAlign: 'center',
  },
  loadingSub: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
  downloadTrack: {
    width: '100%',
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    overflow: 'hidden',
  },
  downloadFill: {
    height: '100%',
    backgroundColor: c.cta,
    borderRadius: radius.pill,
  },
  loadingBtnRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  retryBtn: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  retryBtnText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  cancelBtn: {
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  hudTop: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  hudCircleBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hudTitleArea: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hudTitleText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  hudSubText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  hudBottom: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
  },
  hudBottomCard: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  scrubberHit: {
    paddingVertical: spacing.sm,
  },
  scrubberTrack: {
    height: 5,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    overflow: 'hidden',
  },
  scrubberFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: c.cta,
  },
  hudActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
  },
  hudActionBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
  },
  hudActionIconRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  hudActionCount: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
  },
  selectionBarWrap: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
    alignItems: 'center',
  },
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    gap: spacing.xs,
  },
  selectionSwatches: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  selectionSwatch: {
    width: 24,
    height: 24,
    borderRadius: radius.pill,
  },
  selectionDivider: {
    width: 1,
    height: 20,
    backgroundColor: c.border,
  },
  selectionIconAction: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectionAiAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
  },
  selectionAiText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.ctaText,
  },
  toastWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  toastPill: {
    backgroundColor: c.cta,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  toastText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  pressed: {
    opacity: 0.72,
  },
});
