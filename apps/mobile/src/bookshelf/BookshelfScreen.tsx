import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { Stack, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  CloudDownload,
  Menu,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react-native';
import { Text, TextInput } from '@/components/AppText';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';
import {
  fontWeight,
  iconSize,
  iconStroke,
  lineHeight,
  radius,
  spacing,
  typeScale,
  useTheme,
  useThemedStyles,
  type ThemeColors,
} from '@/theme';
import { nativeBookReaderAvailable } from '../../modules/umeda-book-reader/src';
import WorkbenchScreen from '@/vault/WorkbenchScreen';
import type { ShelfBook } from '../../../../packages/kos-workbench/src/bookshelf/model';
import { uniqueId } from '../../../../packages/kos-workbench/src/library/ports';
import { formatBytes } from '../../../../packages/kos-workbench/src/ui/formatBytes';
import { CACHE_LIMIT_OPTIONS } from './bookStorage';
import { useBookshelfData } from './useBookshelfData';
import { BookReaderScreen } from './BookReaderScreen';

type FilterScope = 'all' | 'unclassified' | 'trash' | `tab:${string}`;

function spineAccentColor(colors: ThemeColors, seed: string): string {
  const palette = [
    colors.taskTagBlue,
    colors.taskTagTeal,
    colors.taskTagCoral,
    colors.taskTagGreen,
    colors.taskTagPurple,
    colors.taskTagIndigo,
    colors.taskTagOrange,
    colors.taskTagGray,
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length]!;
}

function stripBookExt(title: string): string {
  return title.replace(/\.(pdf|epub)$/i, '');
}

export default function BookshelfScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useAdaptiveWindow();
  const navigation = usePrimaryNavigation();
  const { colors, mode } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const data = useBookshelfData();

  const [filter, setFilter] = useState<FilterScope>('all');
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [openedBook, setOpenedBook] = useState<ShelfBook | null>(null);
  const [storageSheetOpen, setStorageSheetOpen] = useState(false);
  const [categorySheetOpen, setCategorySheetOpen] = useState(false);
  const [classifyingBook, setClassifyingBook] = useState<ShelfBook | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [restoringId, setRestoringId] = useState('');
  const [notice, setNotice] = useState('');

  const numColumns = width >= 960 ? 4 : width >= 651 ? 3 : 2;
  const tileWidth = Math.max(120, Math.floor((width - spacing.lg * 2 - spacing.lg * (numColumns - 1)) / numColumns));
  const inTrash = filter === 'trash';

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((curr) => (curr === msg ? '' : curr)), 2800);
  }, []);

  const tabs = data.classification?.tabs ?? [];
  const memberships = data.classification?.memberships ?? {};
  const selectedCategory = filter.startsWith('tab:')
    ? tabs.find((item) => `tab:${item.id}` === filter) ?? null
    : null;

  const normalizedTerm = query.trim().toLocaleLowerCase();

  const filteredBooks = useMemo(() => {
    return data.books.filter((book) => {
      if (filter === 'unclassified') {
        if ((memberships[book.id]?.length ?? 0) > 0) return false;
      } else if (filter.startsWith('tab:')) {
        const tabId = filter.slice(4);
        if (!memberships[book.id]?.includes(tabId)) return false;
      }
      if (!normalizedTerm) return true;
      return `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(normalizedTerm);
    });
  }, [data.books, filter, memberships, normalizedTerm]);

  const filteredTrash = useMemo(() => {
    if (!normalizedTerm) return data.trashBooks;
    return data.trashBooks.filter((book) => `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(normalizedTerm));
  }, [data.trashBooks, normalizedTerm]);

  const heroBook = useMemo(() => {
    if (filter !== 'all' || normalizedTerm) return null;
    const started = data.books
      .filter((b) => data.readings[b.id]?.started)
      .sort((a, b) => (data.readings[b.id]?.updatedAt ?? '').localeCompare(data.readings[a.id]?.updatedAt ?? ''));
    return started[0] ?? null;
  }, [data.books, data.readings, filter, normalizedTerm]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await data.refresh();
    } catch {
      flashNotice(t('umedaBookshelf.syncFailed'));
    } finally {
      setRefreshing(false);
    }
  }, [data, flashNotice, t]);

  const handleImportPress = useCallback(async () => {
    try {
      const results = await data.importBooksFromPicker();
      if (results.length > 0) {
        flashNotice(t('umedaBookshelf.importSuccess', { count: results.length }));
      }
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      flashNotice(code === 'BOOK_FILE_TOO_LARGE'
        ? t('umedaBookshelf.importTooLarge')
        : t('umedaBookshelf.importFailed'));
    }
  }, [data, flashNotice, t]);

  // Unified single-dimension filter selector: All / Unclassified / Custom Categories / Manage Categories
  const openFilterMenu = useCallback(async () => {
    const unclassifiedCount = data.books.filter((b) => (memberships[b.id]?.length ?? 0) === 0).length;
    const items = [
      { key: 'all', label: `${t('umedaBookshelf.filterAll')} (${data.books.length})` },
      { key: 'unclassified', label: `${t('umedaBookshelf.filterUnclassified')} (${unclassifiedCount})` },
      ...tabs.map((tab) => ({
        key: `tab:${tab.id}`,
        label: `${tab.name} (${data.books.filter((b) => memberships[b.id]?.includes(tab.id)).length})`,
      })),
      { key: '__manage__', label: t('umedaBookshelf.manageCategories') },
    ];
    const choice = await showActionMenu({
      title: t('umedaBookshelf.categoriesTitle'),
      cancelLabel: t('shared.cancel'),
      items,
      userInterfaceStyle: mode,
    });
    if (choice.kind !== 'action') return;
    if (choice.key === '__manage__') {
      setCategorySheetOpen(true);
    } else {
      setFilter(choice.key as FilterScope);
    }
  }, [data.books, memberships, mode, t, tabs]);

  // Overflow menu for low-frequency lifecycle & system management (Storage, Categories, Trash)
  const openShelfOverflowMenu = useCallback(async () => {
    const storageSuffix = data.storage.totalBytes > 0 ? ` · ${formatBytes(data.storage.totalBytes)}` : '';
    const trashSuffix = data.trashBooks.length > 0 ? ` (${data.trashBooks.length})` : '';
    const items = [
      { key: 'storage', label: `${t('umedaBookshelf.storageManager')}${storageSuffix}` },
      { key: 'categories', label: t('umedaBookshelf.manageCategories') },
      ...(data.canTrash
        ? [
            inTrash
              ? { key: 'exitTrash', label: t('umedaBookshelf.filterAll') }
              : { key: 'trash', label: `${t('umedaBookshelf.trash')}${trashSuffix}` },
          ]
        : []),
    ];
    const choice = await showActionMenu({
      title: t('umedaWork.bookshelf'),
      cancelLabel: t('shared.cancel'),
      items,
      userInterfaceStyle: mode,
    });
    if (choice.kind !== 'action') return;
    if (choice.key === 'storage') setStorageSheetOpen(true);
    else if (choice.key === 'categories') setCategorySheetOpen(true);
    else if (choice.key === 'trash') setFilter('trash');
    else if (choice.key === 'exitTrash') setFilter('all');
  }, [data.canTrash, data.storage.totalBytes, data.trashBooks.length, inTrash, mode, t]);

  const openBookActions = useCallback(async (book: ShelfBook) => {
    const hash = book.file.hash ?? '';
    const isCached = Boolean(hash && data.storage.books[hash]);
    const isDownloading = Boolean(hash && data.storage.downloads[hash]);
    const items = [
      { key: 'open', label: t('umedaBookshelf.openBook') },
      isDownloading
        ? { key: 'cancelDownload', label: t('umedaBookshelf.cancelDownload') }
        : isCached
          ? { key: 'removeLocal', label: t('umedaBookshelf.removeLocalCopy') }
          : { key: 'download', label: t('umedaBookshelf.downloadOffline') },
      { key: 'classify', label: t('umedaBookshelf.classifyBook') },
      ...(data.canTrash && book.file.revision > 0 ? [{ key: 'trash', label: t('umedaBookshelf.moveToTrash') }] : []),
    ];
    // P2 metadata (format & size) disclosed cleanly on demand in the action menu header.
    const metaMessage = `${book.format.toUpperCase()} · ${formatBytes(book.file.size)}`;
    const choice = await showActionMenu({
      title: stripBookExt(book.title),
      message: metaMessage,
      cancelLabel: t('shared.cancel'),
      items,
      userInterfaceStyle: mode,
    });
    if (choice.kind !== 'action') return;
    if (choice.key === 'open') {
      setOpenedBook(book);
    } else if (choice.key === 'download') {
      void data.ensureBookDownloaded(book, true)
        .then(() => flashNotice(t('umedaBookshelf.downloadedOffline')))
        .catch(() => flashNotice(t('umedaBookshelf.downloadFailed')));
    } else if (choice.key === 'cancelDownload' && hash) {
      void data.cancelDownload(hash);
    } else if (choice.key === 'removeLocal') {
      await data.removeBookLocal(book);
      flashNotice(t('umedaBookshelf.localCopyRemoved'));
    } else if (choice.key === 'classify') {
      setClassifyingBook(book);
    } else if (choice.key === 'trash') {
      Alert.alert(
        t('umedaBookshelf.deleteBookConfirmTitle'),
        t('umedaBookshelf.deleteBookConfirmMessage', { title: stripBookExt(book.title) }),
        [
          { text: t('shared.cancel'), style: 'cancel' },
          {
            text: t('umedaBookshelf.moveToTrash'),
            style: 'destructive',
            onPress: () => {
              void data.deleteBookToTrash(book)
                .then(() => flashNotice(t('umedaBookshelf.bookDeleted')))
                .catch(() => flashNotice(t('umedaBookshelf.deleteFailed')));
            },
          },
        ],
      );
    }
  }, [data, flashNotice, mode, t]);

  const handleCreateCategory = useCallback(async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed || categoryBusy) return;
    setCategoryBusy(true);
    try {
      await data.editClassification({ action: 'create', id: uniqueId(), name: trimmed });
      setNewCategoryName('');
      flashNotice(t('umedaBookshelf.categorySaved'));
    } catch {
      flashNotice(t('umedaBookshelf.categorySaveFailed'));
    } finally {
      setCategoryBusy(false);
    }
  }, [categoryBusy, data, flashNotice, newCategoryName, t]);

  const handleDeleteCategory = useCallback(async (tabId: string) => {
    if (categoryBusy) return;
    setCategoryBusy(true);
    try {
      await data.editClassification({ action: 'delete', id: tabId });
      if (filter === `tab:${tabId}`) setFilter('all');
      flashNotice(t('umedaBookshelf.categoryRemoved'));
    } catch {
      flashNotice(t('umedaBookshelf.categorySaveFailed'));
    } finally {
      setCategoryBusy(false);
    }
  }, [categoryBusy, data, filter, flashNotice, t]);

  const handleToggleBookCategory = useCallback(async (book: ShelfBook, tabId: string) => {
    if (categoryBusy) return;
    setCategoryBusy(true);
    try {
      const has = memberships[book.id]?.includes(tabId) ?? false;
      await data.editClassification({
        action: 'classify',
        bookId: book.id,
        add: has ? [] : [tabId],
        remove: has ? [tabId] : [],
      });
    } catch {
      flashNotice(t('umedaBookshelf.categorySaveFailed'));
    } finally {
      setCategoryBusy(false);
    }
  }, [categoryBusy, data, flashNotice, memberships, t]);

  // Android / non-native builds fall back cleanly to the upgraded WebView workbench.
  if (!nativeBookReaderAvailable) {
    return <WorkbenchScreen screen="bookshelf" />;
  }

  // Full-screen immersive native reader when a book is open.
  if (openedBook && data.library) {
    const hash = openedBook.file.hash ?? '';
    const localEntry = hash ? data.storage.books[hash] : undefined;
    const dlState = hash ? data.storage.downloads[hash] ?? null : null;
    return (
      <>
        <Stack.Screen options={{ gestureEnabled: false }} />
        <BookReaderScreen
          book={openedBook}
          library={data.library.service}
          localPath={localEntry?.localPath ?? null}
          downloadState={dlState}
          ensureDownloaded={data.ensureBookDownloaded}
          onCancelDownload={data.cancelDownload}
          onRemoveLocalCopy={data.removeBookLocal}
          onDeleteBook={data.canTrash && openedBook.file.revision > 0 ? data.deleteBookToTrash : undefined}
          onClose={() => setOpenedBook(null)}
        />
      </>
    );
  }

  const goBack = () => {
    if (inTrash) { setFilter('all'); return; }
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const filterPillLabel = filter === 'unclassified'
    ? t('umedaBookshelf.filterUnclassified')
    : selectedCategory
      ? selectedCategory.name
      : t('umedaBookshelf.filterAll');
  const filterActive = filter !== 'all' && !inTrash;
  // Exception-driven sync indicator: silent when synced & online.
  const showExceptionBanner = data.snapshot.offline || !!data.snapshot.error;

  const renderCover = (book: ShelfBook, compact: boolean) => {
    const hash = book.file.hash ?? '';
    const coverUri = hash ? data.storage.covers[hash] : undefined;
    const isCached = Boolean(hash && data.storage.books[hash]);
    const dl = hash ? data.storage.downloads[hash] : undefined;
    const rec = data.readings[book.id];
    const pct = rec?.progress != null ? Math.round(rec.progress * 100) : 0;
    const accent = spineAccentColor(colors, book.id || book.title);

    return (
      <View style={compact ? styles.heroCoverBox : styles.tileCoverBox}>
        {coverUri ? (
          <Image source={{ uri: coverUri }} style={styles.coverImage} contentFit="cover" transition={120} />
        ) : (
          <View style={styles.clothPlaceholder}>
            <View style={[styles.clothSpine, { backgroundColor: accent }]} />
            <View style={styles.clothGroove} />
            <View style={compact ? styles.clothInnerFrameCompact : styles.clothInnerFrame}>
              <View style={styles.clothEmblemWrap}>
                <BookOpen
                  color={colors.textTertiary}
                  size={compact ? iconSize.sm : iconSize.lg}
                  strokeWidth={iconStroke.thin}
                />
              </View>
            </View>
          </View>
        )}

        {/* Exception-driven offline indicator: cached stays silent, only downloading or uncached shown */}
        {dl ? (
          <View style={styles.coverDownloadPill}>
            <Text style={styles.coverDownloadText}>{Math.round(dl.progress * 100)}%</Text>
          </View>
        ) : !isCached && !compact ? (
          <View style={styles.coverCloudBadge}>
            <CloudDownload color={colors.textSecondary} size={iconSize.xs} strokeWidth={iconStroke.regular} />
          </View>
        ) : null}

        {pct > 0 && !compact && (
          <View style={styles.coverProgressBar}>
            <View style={[styles.coverProgressFill, { width: `${pct}%` }]} />
          </View>
        )}
      </View>
    );
  };

  const listHeader = (
    <View style={styles.listHeaderWrap}>
      {data.importing && (
        <View style={styles.statusBanner}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
          <Text style={styles.statusBannerText}>
            {t('umedaBookshelf.importingProgress', { pct: Math.round(data.importProgress * 100) })}
          </Text>
        </View>
      )}

      {heroBook && (
        <View style={styles.heroSection}>
          <Text style={styles.sectionHeading}>{t('umedaBookshelf.currentlyReading')}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpenedBook(heroBook)}
            onLongPress={() => void openBookActions(heroBook)}
            style={({ pressed }) => [styles.heroCard, pressed && styles.pressed]}
            testID="bookshelf.heroCard"
          >
            {renderCover(heroBook, true)}
            <View style={styles.heroInfo}>
              <Text numberOfLines={2} style={styles.heroTitle}>{stripBookExt(heroBook.title)}</Text>
              {!!heroBook.author && (
                <Text numberOfLines={1} style={styles.heroAuthor}>{heroBook.author}</Text>
              )}
              <View style={styles.heroProgressTrack}>
                <View
                  style={[
                    styles.heroProgressFill,
                    { width: `${Math.round((data.readings[heroBook.id]?.progress ?? 0) * 100)}%` },
                  ]}
                />
              </View>
              <Text style={styles.metaText}>
                {Math.round((data.readings[heroBook.id]?.progress ?? 0) * 100)}%
                {(data.readings[heroBook.id]?.annotations ?? 0) > 0
                  ? ` · ${t('umedaBookshelf.marksCount', { count: data.readings[heroBook.id]?.annotations ?? 0 })}`
                  : ''}
              </Text>
            </View>
          </Pressable>
        </View>
      )}
    </View>
  );

  return (
    <SwipeBackContainer
      enabled={filter !== 'all' || router.canGoBack()}
      onSwipeBack={() => {
        if (filter !== 'all') { setFilter('all'); return; }
        goBack();
      }}
      testID="bookshelf.swipeBack"
    >
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <Stack.Screen options={{ gestureEnabled: false }} />

        {/* Row 1: Mathematically centered title, left 1 button, right 2 clean buttons (+ and ...) */}
        <View style={styles.header}>
          <View style={styles.headerCenterTitle} pointerEvents="none">
            <Text numberOfLines={1} style={styles.headerTitle}>
              {inTrash ? t('umedaBookshelf.trash') : t('umedaWork.bookshelf')}
            </Text>
          </View>

          <HomeHeaderGlassButton
            accessibilityLabel={
              inTrash
                ? t('umedaWork.back')
                : navigation?.openMenu && !navigation.persistent
                  ? t('devices.list.a11y.openMenu')
                  : t('umedaWork.back')
            }
            onPress={
              inTrash
                ? () => setFilter('all')
                : navigation?.openMenu && !navigation.persistent
                  ? navigation.openMenu
                  : goBack
            }
            testID={
              inTrash
                ? 'bookshelf.exitTrash'
                : navigation?.openMenu && !navigation.persistent
                  ? 'home.primaryMenu'
                  : 'bookshelf.back'
            }
          >
            {!inTrash && navigation?.openMenu && !navigation.persistent ? (
              <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
            ) : (
              <ChevronLeft color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
            )}
          </HomeHeaderGlassButton>

          <View style={styles.headerRight}>
            {!inTrash && (
              <HomeHeaderGlassButton
                accessibilityLabel={t('umedaBookshelf.importBook')}
                onPress={() => void handleImportPress()}
                testID="bookshelf.importBook"
              >
                <Plus color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
              </HomeHeaderGlassButton>
            )}
            <HomeHeaderGlassButton
              accessibilityLabel={t('umedaBookshelf.moreActions')}
              onPress={() => void openShelfOverflowMenu()}
              testID="bookshelf.moreBtn"
            >
              <MoreHorizontal color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
            </HomeHeaderGlassButton>
          </View>
        </View>

        {/* Exception-only sync/offline notice */}
        {showExceptionBanner && (
          <View style={styles.exceptionBarWrap}>
            <Pressable
              accessibilityRole="button"
              onPress={() => void handleRefresh()}
              style={styles.exceptionBar}
            >
              <Text numberOfLines={1} style={styles.exceptionBarText}>
                {data.snapshot.offline ? t('umedaBookshelf.offlineNotice') : t('umedaBookshelf.syncFailed')}
              </Text>
            </Pressable>
          </View>
        )}

        {/* Row 2: Unified Search + Single Category Filter Pill (replaces 2 separate cluttered rows) */}
        {!inTrash && (
          <View style={styles.searchFilterRow}>
            <View style={styles.searchBox}>
              <Search color={colors.textTertiary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
              <TextInput
                style={styles.searchInput}
                value={query}
                onChangeText={setQuery}
                placeholder={t('umedaBookshelf.searchPlaceholder')}
                placeholderTextColor={colors.textPlaceholder}
                returnKeyType="search"
              />
              {query.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('shared.close')}
                  onPress={() => setQuery('')}
                  style={styles.clearBtn}
                >
                  <X color={colors.textSecondary} size={iconSize.xs} strokeWidth={iconStroke.regular} />
                </Pressable>
              )}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('umedaBookshelf.categoriesTitle')}
              onPress={() => void openFilterMenu()}
              style={({ pressed }) => [
                styles.filterPill,
                filterActive && styles.filterPillActive,
                pressed && styles.pressed,
              ]}
              testID="bookshelf.filterPill"
            >
              <Text
                numberOfLines={1}
                style={filterActive ? styles.filterPillTextActive : styles.filterPillText}
              >
                {filterPillLabel}
              </Text>
              <ChevronDown
                color={filterActive ? colors.ctaText : colors.textSecondary}
                size={iconSize.xs}
                strokeWidth={iconStroke.regular}
              />
            </Pressable>
          </View>
        )}

        {/* Main Content: Trash List or De-noised Borderless Book Grid */}
        {!data.available ? (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyDesc}>{t('files.vault.empty')}</Text>
          </View>
        ) : inTrash ? (
          <FlatList
            data={filteredTrash}
            keyExtractor={(item) => `${item.id}:${item.file.revision}`}
            contentContainerStyle={[styles.trashList, { paddingBottom: Math.max(insets.bottom, spacing.xl) }]}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
            ListEmptyComponent={
              <View style={styles.emptyWrap}>
                <Trash2 color={colors.textTertiary} size={iconSize.xl} strokeWidth={iconStroke.regular} />
                <Text style={styles.emptyTitle}>{t('umedaBookshelf.trashEmpty')}</Text>
              </View>
            }
            renderItem={({ item }) => (
              <View style={styles.trashRow}>
                <View style={styles.trashInfo}>
                  <Text numberOfLines={1} style={styles.trashTitle}>{stripBookExt(item.title)}</Text>
                  <Text style={styles.metaText}>
                    {item.format.toUpperCase()} · {formatBytes(item.file.size)}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  disabled={restoringId === item.id}
                  onPress={() => {
                    setRestoringId(item.id);
                    void data.restoreBookFromTrash(item)
                      .then((outcome) => {
                        flashNotice(
                          outcome === 'restored'
                            ? t('umedaBookshelf.bookRestored')
                            : outcome === 'purged'
                              ? t('umedaBookshelf.bookRestorePurged')
                              : t('umedaBookshelf.bookRestoreFailed'),
                        );
                      })
                      .finally(() => setRestoringId(''));
                  }}
                  style={({ pressed }) => [styles.restoreBtn, pressed && styles.pressed]}
                >
                  <RotateCcw color={colors.ctaText} size={iconSize.xs} strokeWidth={iconStroke.regular} />
                  <Text style={styles.restoreBtnText}>{t('umedaBookshelf.restore')}</Text>
                </Pressable>
              </View>
            )}
          />
        ) : (
          <FlatList
            key={`grid-${numColumns}`}
            data={filteredBooks}
            numColumns={numColumns}
            keyExtractor={(item) => `${item.id}:${item.file.hash ?? ''}`}
            columnWrapperStyle={styles.gridRow}
            contentContainerStyle={[styles.gridContent, { paddingBottom: Math.max(insets.bottom, spacing.xl) }]}
            ListHeaderComponent={listHeader}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} />}
            ListEmptyComponent={
              data.snapshot.loading ? (
                <View style={styles.emptyWrap}>
                  <ActivityIndicator color={colors.textSecondary} />
                </View>
              ) : (
                <View style={styles.emptyWrap}>
                  <BookOpen color={colors.textTertiary} size={iconSize.xl} strokeWidth={iconStroke.regular} />
                  <Text style={styles.emptyTitle}>
                    {normalizedTerm || filter !== 'all'
                      ? t('umedaBookshelf.noMatchingBooks')
                      : t('umedaBookshelf.emptyTitle')}
                  </Text>
                  <Text style={styles.emptyDesc}>
                    {normalizedTerm || filter !== 'all'
                      ? t('umedaBookshelf.noMatchingBooksHint')
                      : t('umedaBookshelf.emptyHint')}
                  </Text>
                  {normalizedTerm || filter !== 'all' ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => { setQuery(''); setFilter('all'); }}
                      style={({ pressed }) => [styles.secondaryCta, pressed && styles.pressed]}
                    >
                      <Text style={styles.secondaryCtaText}>{t('umedaBookshelf.clearFilters')}</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handleImportPress()}
                      style={({ pressed }) => [styles.emptyCta, pressed && styles.pressed]}
                    >
                      <Plus color={colors.ctaText} size={iconSize.md} strokeWidth={iconStroke.regular} />
                      <Text style={styles.emptyCtaText}>{t('umedaBookshelf.importBook')}</Text>
                    </Pressable>
                  )}
                </View>
              )
            }
            renderItem={({ item }) => {
              const rec = data.readings[item.id];
              const pct = rec?.progress != null ? Math.round(rec.progress * 100) : 0;
              return (
                <View style={[styles.tileWrap, { width: tileWidth }]}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setOpenedBook(item)}
                    onLongPress={() => void openBookActions(item)}
                    style={({ pressed }) => [styles.tileBare, pressed && styles.pressed]}
                  >
                    {renderCover(item, false)}
                    <View style={styles.tileBody}>
                      <Text numberOfLines={2} style={styles.tileTitle}>{stripBookExt(item.title)}</Text>
                      {!!item.author && (
                        <Text numberOfLines={1} style={styles.tileAuthor}>{item.author}</Text>
                      )}
                      <View style={styles.tileFooterRow}>
                        <Text numberOfLines={1} style={styles.metaText}>
                          {pct > 0 ? `${pct}%` : ''}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t('umedaBookshelf.moreActions')}
                          hitSlop={10}
                          onPress={() => void openBookActions(item)}
                          style={styles.tileMoreBtn}
                        >
                          <MoreHorizontal color={colors.textTertiary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                        </Pressable>
                      </View>
                    </View>
                  </Pressable>
                </View>
              );
            }}
          />
        )}

        {!!notice && (
          <View style={[styles.toastWrap, { bottom: Math.max(insets.bottom, spacing.md) + spacing.md }]} pointerEvents="none">
            <View style={styles.toastPill}>
              <Text style={styles.toastText}>{notice}</Text>
            </View>
          </View>
        )}

        {/* Storage & Offline Manager Sheet */}
        <Modal
          visible={storageSheetOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setStorageSheetOpen(false)}
        >
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaBookshelf.storageManager')}</Text>
              <Pressable onPress={() => setStorageSheetOpen(false)} style={styles.modalCloseBtn}>
                <X color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalContent}>
              <View style={styles.storageCard}>
                <View style={styles.storageRow}>
                  <Text style={styles.storageLabel}>{t('umedaBookshelf.localBooksSize')}</Text>
                  <Text style={styles.storageValue}>{formatBytes(data.storage.totalBytes)}</Text>
                </View>
                <View style={styles.storageDivider} />
                <View style={styles.storageRow}>
                  <Text style={styles.storageLabel}>{t('umedaBookshelf.cachedBooksCount')}</Text>
                  <Text style={styles.storageValue}>
                    {Object.keys(data.storage.books).length} / {data.books.length}
                  </Text>
                </View>
              </View>

              <View style={styles.storageCard}>
                <View style={styles.storageRow}>
                  <View style={styles.storageSwitchCopy}>
                    <Text style={styles.storageLabel}>{t('umedaBookshelf.wifiAutoPreload')}</Text>
                    <Text style={styles.storageHint}>{t('umedaBookshelf.wifiAutoPreloadHint')}</Text>
                  </View>
                  <Switch
                    value={data.storage.wifiPreloadEnabled}
                    onValueChange={(v) => void data.updateWifiPreload(v)}
                  />
                </View>
              </View>

              <Text style={styles.modalSectionLabel}>{t('umedaBookshelf.cacheLimitLabel')}</Text>
              <View style={styles.limitRow}>
                {CACHE_LIMIT_OPTIONS.map((opt) => {
                  const active = data.storage.cacheLimitBytes === opt.bytes;
                  return (
                    <Pressable
                      key={opt.bytes}
                      accessibilityRole="button"
                      onPress={() => void data.updateCacheLimit(opt.bytes)}
                      style={[styles.limitChip, active && styles.limitChipActive]}
                    >
                      <Text style={active ? styles.filterPillTextActive : styles.filterPillText}>{t(opt.labelKey)}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void data.clearCache().then((res) => {
                    flashNotice(t('umedaBookshelf.cacheCleared', { size: formatBytes(res.removedBytes) }));
                  });
                }}
                style={({ pressed }) => [styles.clearCacheBtn, pressed && styles.pressed]}
              >
                <Text style={styles.clearCacheText}>{t('umedaBookshelf.clearUnpinnedCache')}</Text>
              </Pressable>
              <Text style={styles.storageHint}>{t('umedaBookshelf.clearUnpinnedHint')}</Text>
            </ScrollView>
          </View>
        </Modal>

        {/* Category Management Sheet */}
        <Modal
          visible={categorySheetOpen}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setCategorySheetOpen(false)}
        >
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('umedaBookshelf.manageCategories')}</Text>
              <Pressable onPress={() => setCategorySheetOpen(false)} style={styles.modalCloseBtn}>
                <X color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalContent} keyboardShouldPersistTaps="handled">
              <View style={styles.newCatRow}>
                <TextInput
                  style={styles.newCatInput}
                  value={newCategoryName}
                  onChangeText={setNewCategoryName}
                  placeholder={t('umedaBookshelf.newCategoryPlaceholder')}
                  placeholderTextColor={colors.textPlaceholder}
                  onSubmitEditing={() => void handleCreateCategory()}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={categoryBusy || !newCategoryName.trim()}
                  onPress={() => void handleCreateCategory()}
                  style={({ pressed }) => [styles.addCatBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.addCatBtnText}>{t('umedaBookshelf.createCategory')}</Text>
                </Pressable>
              </View>
              {tabs.map((tab) => (
                <View key={tab.id} style={styles.catRow}>
                  <Text numberOfLines={1} style={styles.catRowName}>{tab.name}</Text>
                  <Pressable
                    accessibilityRole="button"
                    disabled={categoryBusy}
                    onPress={() => void handleDeleteCategory(tab.id)}
                    style={styles.catDeleteBtn}
                  >
                    <Trash2 color={colors.textSecondary} size={iconSize.sm} strokeWidth={iconStroke.regular} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          </View>
        </Modal>

        {/* Book Classification Sheet */}
        <Modal
          visible={!!classifyingBook}
          animationType="slide"
          presentationStyle="pageSheet"
          onRequestClose={() => setClassifyingBook(null)}
        >
          <View style={styles.modalRoot}>
            <View style={styles.modalHeader}>
              <Text numberOfLines={1} style={styles.modalTitle}>
                {classifyingBook ? stripBookExt(classifyingBook.title) : ''}
              </Text>
              <Pressable onPress={() => setClassifyingBook(null)} style={styles.modalCloseBtn}>
                <X color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalContent}>
              {!tabs.length ? (
                <Text style={styles.emptyDesc}>{t('umedaBookshelf.noCategoriesYet')}</Text>
              ) : (
                tabs.map((tab) => {
                  const selected = classifyingBook ? (memberships[classifyingBook.id]?.includes(tab.id) ?? false) : false;
                  return (
                    <Pressable
                      key={tab.id}
                      accessibilityRole="button"
                      disabled={categoryBusy}
                      onPress={() => { if (classifyingBook) void handleToggleBookCategory(classifyingBook, tab.id); }}
                      style={({ pressed }) => [styles.catRow, pressed && styles.pressed]}
                    >
                      <Text numberOfLines={1} style={styles.catRowName}>{tab.name}</Text>
                      {selected && <Check color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.medium} />}
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        </Modal>
      </View>
    </SwipeBackContainer>
  );
}

const makeStyles = (c: ThemeColors) => StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: c.surface,
  },
  header: {
    position: 'relative',
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
  },
  headerCenterTitle: {
    position: 'absolute',
    left: 108,
    right: 108,
    top: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: c.textPrimary,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  exceptionBarWrap: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs,
  },
  exceptionBar: {
    backgroundColor: c.surfaceChip,
    borderRadius: radius.control,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    alignItems: 'center',
  },
  exceptionBarText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.statusAccent,
  },
  searchFilterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.md,
  },
  searchBox: {
    flex: 1,
    minHeight: 38,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
  },
  searchInput: {
    flex: 1,
    minHeight: 36,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
  },
  clearBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 38,
    maxWidth: 132,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
  },
  filterPillActive: {
    backgroundColor: c.cta,
    borderColor: c.cta,
  },
  filterPillText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.textSecondary,
    flexShrink: 1,
  },
  filterPillTextActive: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
    flexShrink: 1,
  },
  gridContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
  },
  gridRow: {
    gap: spacing.lg,
    marginBottom: spacing.xl,
  },
  listHeaderWrap: {
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.control,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
  },
  statusBannerText: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.textSecondary,
  },
  heroSection: {
    gap: spacing.sm,
  },
  sectionHeading: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.textSecondary,
  },
  heroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
    borderRadius: radius.container,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
  },
  heroCoverBox: {
    width: 52,
    aspectRatio: 2 / 3,
    borderRadius: radius.micro,
    overflow: 'hidden',
    backgroundColor: c.surfaceChip,
    borderWidth: 1,
    borderColor: c.border,
  },
  heroInfo: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  heroTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.semibold,
    color: c.textPrimary,
  },
  heroAuthor: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  heroProgressTrack: {
    height: 3,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    overflow: 'hidden',
    marginTop: spacing.xs,
  },
  heroProgressFill: {
    height: '100%',
    borderRadius: radius.pill,
    backgroundColor: c.cta,
  },
  // De-noised borderless book tile — explicit column width keeps orphan last-row cards aligned!
  tileWrap: {
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 0,
  },
  tileBare: {
    width: '100%',
  },
  tileCoverBox: {
    width: '100%',
    aspectRatio: 2 / 3,
    borderRadius: radius.control,
    overflow: 'hidden',
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    position: 'relative',
  },
  coverImage: {
    width: '100%',
    height: '100%',
  },
  clothPlaceholder: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: c.surfaceElevated,
  },
  clothSpine: {
    width: 4,
    height: '100%',
    opacity: 0.72,
  },
  clothGroove: {
    width: 1,
    height: '100%',
    backgroundColor: c.border,
  },
  clothInnerFrame: {
    flex: 1,
    margin: spacing.md,
    borderRadius: radius.micro,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clothInnerFrameCompact: {
    flex: 1,
    margin: spacing.xs,
    borderRadius: radius.micro,
    borderWidth: 1,
    borderColor: c.border,
    backgroundColor: c.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clothEmblemWrap: {
    opacity: 0.42,
  },
  coverCloudBadge: {
    position: 'absolute',
    right: spacing.xs,
    bottom: spacing.xs,
    width: 24,
    height: 24,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverDownloadPill: {
    position: 'absolute',
    right: spacing.xs,
    bottom: spacing.xs,
    minWidth: 34,
    height: 22,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverDownloadText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  coverProgressBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 3,
    backgroundColor: c.surfaceChip,
  },
  coverProgressFill: {
    height: '100%',
    backgroundColor: c.cta,
  },
  tileBody: {
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  tileTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
    minHeight: 40,
  },
  tileAuthor: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  tileFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 20,
  },
  metaText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
    flexShrink: 1,
  },
  tileMoreBtn: {
    padding: spacing.xs,
    marginRight: -spacing.xs,
  },
  trashList: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
  },
  trashRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
  },
  trashInfo: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  trashTitle: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  restoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 34,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
  },
  restoreBtnText: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: {
    fontSize: typeScale.body,
    lineHeight: lineHeight.body,
    fontWeight: fontWeight.semibold,
    color: c.textPrimary,
    textAlign: 'center',
  },
  emptyDesc: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
    textAlign: 'center',
  },
  emptyCta: {
    marginTop: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: c.cta,
  },
  emptyCtaText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  secondaryCta: {
    marginTop: spacing.sm,
    minHeight: 40,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryCtaText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  toastWrap: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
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
  modalRoot: {
    flex: 1,
    backgroundColor: c.surface,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
  },
  modalTitle: {
    flex: 1,
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: c.textPrimary,
  },
  modalCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: c.surfaceChip,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalContent: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  modalSectionLabel: {
    fontSize: typeScale.footnote,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.medium,
    color: c.textSecondary,
    marginTop: spacing.xs,
  },
  storageCard: {
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.container,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  storageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  storageDivider: {
    height: 1,
    backgroundColor: c.border,
  },
  storageSwitchCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  storageLabel: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  storageValue: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textSecondary,
  },
  storageHint: {
    fontSize: typeScale.caption,
    lineHeight: lineHeight.caption,
    fontWeight: fontWeight.regular,
    color: c.textTertiary,
  },
  limitRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  limitChip: {
    flex: 1,
    minHeight: 40,
    borderRadius: radius.control,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  limitChipActive: {
    backgroundColor: c.cta,
    borderColor: c.cta,
  },
  clearCacheBtn: {
    minHeight: 44,
    borderRadius: radius.control,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.xs,
  },
  clearCacheText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  newCatRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  newCatInput: {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.control,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
    fontSize: typeScale.bodySmall,
    fontWeight: fontWeight.regular,
    color: c.textPrimary,
  },
  addCatBtn: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.control,
    backgroundColor: c.cta,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addCatBtnText: {
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.ctaText,
  },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.control,
    backgroundColor: c.surfaceElevated,
    borderWidth: 1,
    borderColor: c.border,
  },
  catRowName: {
    flex: 1,
    minWidth: 0,
    fontSize: typeScale.bodySmall,
    lineHeight: lineHeight.bodySmall,
    fontWeight: fontWeight.medium,
    color: c.textPrimary,
  },
  catDeleteBtn: {
    padding: spacing.sm,
  },
  pressed: {
    opacity: 0.72,
  },
});
