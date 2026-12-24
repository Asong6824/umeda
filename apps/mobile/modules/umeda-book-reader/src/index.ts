import type { ViewProps } from 'react-native';
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';

export interface LocalBookEntry {
  hash: string;
  ext: 'pdf' | 'epub';
  localUri: string;
  localPath: string;
  bytes: number;
  updatedAt: number;
}

export interface LocalBookInventory {
  books: Record<string, LocalBookEntry>;
  covers: Record<string, string>;
  totalBytes: number;
}

export interface BookDownloadResult {
  hash: string;
  ext: 'pdf' | 'epub';
  localUri: string;
  localPath: string;
  bytes: number;
  coverUri?: string;
}

export interface BookDownloadProgressEvent {
  hash: string;
  bytesWritten: number;
  totalBytes: number;
  progress: number;
}

export interface ImportedBookFile {
  hash: string;
  size: number;
  ext: 'pdf' | 'epub';
  localUri: string;
  localPath: string;
  fileName: string;
  coverUri?: string;
}

export interface FileSliceResult {
  base64: string;
  length: number;
  sha256: string;
}

export interface NativeTocItem {
  id: string;
  label: string;
  target: string;
  page?: number;
  depth: number;
}

export interface NativeSearchResult {
  id: string;
  location: string;
  positionLabel: string;
  excerpt: string;
  page?: number;
  chapterIndex?: number;
}

export interface NativePdfSelectionEvent {
  text: string;
  page?: number;
  location?: string;
  positionLabel?: string;
  rects?: Array<{ x: number; y: number; width: number; height: number }>;
}

export interface NativeEpubSelectionEvent {
  text: string;
  location?: string;
  cfiRange?: string;
  positionLabel?: string;
}

export type PdfDisplayMode = 'continuous' | 'singlePage' | 'twoUp';
export type BookReaderTheme = 'paper' | 'white' | 'sepia' | 'dark';
export type EpubLayoutMode = 'paginated' | 'scrolled';
export type EpubFontFamily = 'serif' | 'sans' | 'hei';

type NativeEvent<T> = { nativeEvent: T };

export interface UmedaPdfReaderViewProps extends ViewProps {
  filePath: string;
  initialPage?: number;
  displayMode?: PdfDisplayMode;
  theme?: BookReaderTheme;
  annotationsJson?: string;
  goToRequest?: { page: number; requestId: number } | null;
  searchRequest?: { query: string; requestId: number } | null;
  clearSelectionRequestId?: number;
  onDocumentLoaded?: (event: NativeEvent<{ pageCount: number; toc: NativeTocItem[] }>) => void;
  onPageChanged?: (event: NativeEvent<{ page: number; pageCount: number; location: string; positionLabel: string; progress: number; isZoomed: boolean }>) => void;
  onTap?: (event: NativeEvent<Record<string, never>>) => void;
  onScrollActivity?: (event: NativeEvent<Record<string, never>>) => void;
  onSelectionChanged?: (event: NativeEvent<NativePdfSelectionEvent>) => void;
  onAnnotationTap?: (event: NativeEvent<{ annotationId: string }>) => void;
  onSearchResults?: (event: NativeEvent<{ requestId: number; results: NativeSearchResult[] }>) => void;
  onError?: (event: NativeEvent<{ code: string; message: string }>) => void;
}

export interface UmedaEpubReaderViewProps extends ViewProps {
  filePath: string;
  initialLocation?: string;
  layoutMode?: EpubLayoutMode;
  theme?: BookReaderTheme;
  fontFamily?: EpubFontFamily;
  fontSize?: number;
  lineHeight?: number;
  annotationsJson?: string;
  goToRequest?: { target: string; requestId: number } | null;
  searchRequest?: { query: string; requestId: number } | null;
  clearSelectionRequestId?: number;
  onDocumentLoaded?: (event: NativeEvent<{ chapterCount: number; title?: string; author?: string; toc: NativeTocItem[] }>) => void;
  onLocationChanged?: (event: NativeEvent<{ location: string; chapterIndex: number; chapterCount: number; chapterTitle: string; pageInChapter: number; pagesInChapter: number; progress: number; positionLabel: string }>) => void;
  onTap?: (event: NativeEvent<Record<string, never>>) => void;
  onScrollActivity?: (event: NativeEvent<Record<string, never>>) => void;
  onSelectionChanged?: (event: NativeEvent<NativeEpubSelectionEvent>) => void;
  onAnnotationTap?: (event: NativeEvent<{ annotationId: string }>) => void;
  onSearchResults?: (event: NativeEvent<{ requestId: number; results: NativeSearchResult[] }>) => void;
  onError?: (event: NativeEvent<{ code: string; message: string }>) => void;
}

interface UmedaBookReaderNativeModule {
  available?: boolean;
  inspectLocalBooks(scope: string): Promise<LocalBookInventory>;
  downloadBook(url: string, scope: string, hash: string, ext: string, expectedSize: number): Promise<BookDownloadResult>;
  cancelDownload(hash: string): Promise<void>;
  deleteLocalBook(scope: string, hash: string, ext: string): Promise<boolean>;
  evictUnpinnedBooks(scope: string, keepHashes: string[], maxBytes: number): Promise<{ removedCount: number; removedBytes: number }>;
  generateCover(localPath: string, scope: string, hash: string, format: string): Promise<string | null>;
  importLocalFile(sourceUri: string, scope: string): Promise<ImportedBookFile>;
  readFileSliceBase64(localPath: string, offset: number, length: number): Promise<FileSliceResult>;
  addListener?(eventName: 'onDownloadProgress', listener: (event: BookDownloadProgressEvent) => void): { remove(): void };
}

export const nativeBookReaderModule = requireOptionalNativeModule<UmedaBookReaderNativeModule>('UmedaBookReader');
export const nativeBookReaderAvailable = Boolean(nativeBookReaderModule?.available);

export const NativePdfReaderView = nativeBookReaderAvailable
  ? requireNativeViewManager<UmedaPdfReaderViewProps>('UmedaBookReader', 'PdfReader')
  : null;

export const NativeEpubReaderView = nativeBookReaderAvailable
  ? requireNativeViewManager<UmedaEpubReaderViewProps>('UmedaBookReader', 'EpubReader')
  : null;
