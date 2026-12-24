import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { getActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { getMobileAuthOwner, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { mobileLibrary } from '@/vault/runtime';
import { vaultStorageScope } from '@/vault/scope';
import { subscribeVaultChanges } from '@/vault/events';
import { bookshelfBooks, bookshelfReading, bookshelfTrashBooks, type ShelfBook } from '../../../../packages/kos-workbench/src/bookshelf/model';
import { BOOKSHELF_PATH, type BookshelfClassification, type ShelfEdit } from '../../../../packages/kos-workbench/src/bookshelf/state';
import type { WorkbenchSnapshot } from '../../../../packages/kos-workbench/src/library/model';
import {
  cancelBookDownload,
  clearUnpinnedBookCache,
  downloadBookLocally,
  getBookStorageSnapshot,
  maybePreloadRecentBooksOnWifi,
  pinBookHash,
  refreshBookStorageInventory,
  removeLocalBookCopy,
  setBookCacheLimit,
  setWifiPreloadEnabled,
  subscribeBookStorage,
  syncCloudCoversForBooks,
  uploadLocalCoverToCloud,
} from './bookStorage';
import { pickAndImportBooks, type BookImportResult } from './bookImport';

export type BookReadingSummary = Awaited<ReturnType<typeof bookshelfReading>>;

const EMPTY_SNAPSHOT: WorkbenchSnapshot = {
  catalog: { vaults: [], files: {}, cursors: {}, updatedAt: 0 },
  pending: [],
  loading: true,
  offline: false,
  error: null,
  conflicts: [],
  progress: 0,
};

export function useBookshelfData() {
  const owner = useSyncExternalStore(subscribeMobileAuthOwner, getMobileAuthOwner);
  const routeGen = useSelfHostedRelayRouteGeneration();
  const route = getActiveSelfHostedRelay();
  const scope = useMemo(() => (route ? vaultStorageScope(owner.accountKey, route) : ''), [owner.accountKey, route, routeGen]);
  const library = useMemo(() => mobileLibrary(), [owner.accountKey, owner.generation, routeGen]);

  const subscribe = useCallback((listener: () => void) => {
    if (!library) return () => {};
    return library.service.subscribe(listener);
  }, [library]);

  const getSnapshot = useCallback((): WorkbenchSnapshot => {
    return library ? library.service.getSnapshot() : EMPTY_SNAPSHOT;
  }, [library]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const storage = useSyncExternalStore(subscribeBookStorage, getBookStorageSnapshot);

  const [classification, setClassification] = useState<BookshelfClassification | null>(null);
  const [categoryError, setCategoryError] = useState(false);
  const [readings, setReadings] = useState<Record<string, BookReadingSummary>>({});
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const categoryGenRef = useRef(0);

  const books = useMemo(() => (library ? bookshelfBooks(library.service) : []), [library, snapshot]);
  const trashBooks = useMemo(() => (library ? bookshelfTrashBooks(library.service) : []), [library, snapshot]);
  const canTrash = snapshot.catalog.capabilities?.includes('vault-library-v1') === true;

  // Boot library service and scan native local book blobs + covers.
  useEffect(() => {
    if (!library || !scope) return;
    void library.service.ready().catch(() => undefined);
    void refreshBookStorageInventory(scope);
  }, [library, scope]);

  // Refresh catalog on cloud vault change notices when app is active.
  useEffect(() => {
    if (!library) return;
    return subscribeVaultChanges(() => {
      if (AppState.currentState === 'active') {
        void library.service.refresh().catch(() => undefined);
      }
    });
  }, [library]);

  // Load bookshelf classifications whenever catalog/pending bookshelf.json changes.
  const categoryVersion = useMemo(() => {
    if (!library) return '';
    return JSON.stringify(snapshot.catalog.vaults.map((v) => [
      v.id,
      library.service.files(v.id).filter((f) => f.path === BOOKSHELF_PATH).map((f) => [f.hash, f.revision]),
      snapshot.pending.filter((e) => e.vaultId === v.id && e.path === BOOKSHELF_PATH).map((e) => e.text),
    ])) + JSON.stringify(books.map((b) => [b.id, b.file.path]));
  }, [library, snapshot, books]);

  useEffect(() => {
    if (!library) return;
    const gen = ++categoryGenRef.current;
    void library.service.readBookshelf().then((value) => {
      if (gen !== categoryGenRef.current) return;
      setClassification(value);
      setCategoryError(value.unavailableVaultIds.length > 0);
    }).catch(() => {
      if (gen === categoryGenRef.current) setCategoryError(true);
    });
  }, [library, categoryVersion]);

  // Read cached reading progress for all visible books in batches (lightweight local JSON, never book bytes).
  const bookIdsKey = useMemo(() => books.map((b) => `${b.id}:${b.file.hash ?? ''}`).join('|'), [books]);
  useEffect(() => {
    if (!library || !books.length) return;
    let alive = true;
    void (async () => {
      const next: Record<string, BookReadingSummary> = {};
      for (const book of books) {
        if (!alive) return;
        try {
          next[book.id] = await bookshelfReading(library.service, book);
        } catch {
          // Keep partial readings resilient.
        }
      }
      if (alive) setReadings(next);
    })();
    return () => { alive = false; };
  }, [library, bookIdsKey, snapshot.catalog.updatedAt]);

  // Fetch lightweight cloud cover thumbnails (15-30 KB) for uncached books on the shelf.
  useEffect(() => {
    if (!route?.baseUrl || !scope || !library || !books.length) return;
    const candidates = books
      .filter((b): b is ShelfBook & { file: { hash: string } } => typeof b.file.hash === 'string' && b.file.hash.length === 64)
      .map((b) => ({ vaultId: b.vaultId, hash: b.file.hash }));
    if (!candidates.length) return;
    void syncCloudCoversForBooks({
      baseUrl: route.baseUrl,
      scope,
      books: candidates,
      filesForVault: (vaultId) => library.service.files(vaultId),
    });
  }, [route?.baseUrl, scope, library, bookIdsKey, snapshot.catalog.updatedAt]);

  // Also backfill any locally rendered Mobile cover thumbnails up to cloud if missing.
  useEffect(() => {
    if (!route?.baseUrl || !library || !books.length) return;
    for (const book of books) {
      const hash = book.file.hash;
      const coverUri = hash ? storage.covers[hash] : undefined;
      if (!hash || !coverUri) continue;
      void uploadLocalCoverToCloud({
        baseUrl: route.baseUrl,
        vaultId: book.vaultId,
        hash,
        coverUri,
        existingFiles: library.service.files(book.vaultId),
      });
    }
  }, [route?.baseUrl, library, bookIdsKey, storage.covers, snapshot.catalog.updatedAt]);

  // Wi-Fi smart preload for the top recently-read books.
  useEffect(() => {
    if (!route?.baseUrl || !scope || !books.length) return;
    const recentlyRead = books
      .filter((b) => readings[b.id]?.started)
      .sort((a, b) => (readings[b.id]?.updatedAt ?? '').localeCompare(readings[a.id]?.updatedAt ?? ''))
      .slice(0, 3)
      .map((b) => ({ vaultId: b.vaultId, file: b.file, format: b.format }));
    if (!recentlyRead.length) return;
    const timer = setTimeout(() => {
      void maybePreloadRecentBooksOnWifi({ baseUrl: route.baseUrl, scope, candidates: recentlyRead });
    }, 1500);
    return () => clearTimeout(timer);
  }, [route?.baseUrl, scope, books, readings]);

  const refresh = useCallback(async () => {
    if (!library || !scope) return;
    await library.service.refresh();
    await refreshBookStorageInventory(scope);
    try {
      const next = await library.service.readBookshelf();
      setClassification(next);
      setCategoryError(next.unavailableVaultIds.length > 0);
    } catch {
      setCategoryError(true);
    }
  }, [library, scope]);

  const editClassification = useCallback(async (edit: ShelfEdit) => {
    if (!library) return null;
    categoryGenRef.current += 1;
    const next = await library.service.editBookshelf(edit);
    setClassification(next);
    setCategoryError(next.unavailableVaultIds.length > 0);
    return next;
  }, [library]);

  const ensureBookDownloaded = useCallback(async (book: ShelfBook, autoPin = true) => {
    if (!route?.baseUrl || !scope) throw new Error('LIBRARY_UNAVAILABLE');
    return downloadBookLocally({
      baseUrl: route.baseUrl,
      scope,
      vaultId: book.vaultId,
      file: book.file,
      format: book.format,
      autoPin,
    });
  }, [route?.baseUrl, scope]);

  const removeBookLocal = useCallback(async (book: ShelfBook) => {
    if (!scope || !book.file.hash) return;
    await removeLocalBookCopy(scope, book.file.hash, book.format);
  }, [scope]);

  const pinBookLocal = useCallback(async (book: ShelfBook) => {
    if (!scope || !book.file.hash) return;
    await pinBookHash(scope, book.file.hash);
  }, [scope]);

  const deleteBookToTrash = useCallback(async (book: ShelfBook) => {
    if (!library) return;
    await library.service.deleteFile(book.vaultId, book.file.path, book.file.revision);
    if (scope && book.file.hash) {
      await removeLocalBookCopy(scope, book.file.hash, book.format);
    }
  }, [library, scope]);

  const restoreBookFromTrash = useCallback(async (book: ShelfBook): Promise<'restored' | 'purged' | 'failed'> => {
    if (!library) return 'failed';
    let before: number | undefined;
    let targetRevision: number | null = null;
    let sawPurged = false;
    for (let page = 0; page < 10; page++) {
      const res = await library.service.history(book.vaultId, book.file.path, before);
      const match = res.files.find((item) => !item.deleted && !item.purged);
      if (match) { targetRevision = match.revision; break; }
      if (res.files.some((item) => !item.deleted && item.purged)) sawPurged = true;
      if (!res.more || !res.files.length) break;
      before = res.files.at(-1)?.revision;
    }
    if (targetRevision === null) return sawPurged ? 'purged' : 'failed';
    await library.service.restore(book.vaultId, book.file.path, targetRevision, book.file.revision);
    return 'restored';
  }, [library]);

  const importBooksFromPicker = useCallback(async (targetVaultId?: string): Promise<BookImportResult[]> => {
    setImporting(true);
    setImportProgress(0);
    try {
      return await pickAndImportBooks({
        targetVaultId,
        onProgress: (ratio) => setImportProgress(ratio),
      });
    } finally {
      setImporting(false);
      setImportProgress(0);
    }
  }, []);

  const clearCache = useCallback(() => clearUnpinnedBookCache(scope), [scope]);
  const updateCacheLimit = useCallback((bytes: number) => setBookCacheLimit(scope, bytes), [scope]);
  const updateWifiPreload = useCallback((enabled: boolean) => setWifiPreloadEnabled(scope, enabled), [scope]);

  return {
    available: Boolean(route?.authMode === 'none' && library),
    scope,
    library,
    snapshot,
    books,
    trashBooks,
    canTrash,
    classification,
    categoryError,
    readings,
    storage,
    importing,
    importProgress,
    refresh,
    editClassification,
    ensureBookDownloaded,
    cancelDownload: cancelBookDownload,
    removeBookLocal,
    pinBookLocal,
    deleteBookToTrash,
    restoreBookFromTrash,
    importBooksFromPicker,
    clearCache,
    updateCacheLimit,
    updateWifiPreload,
  };
}
