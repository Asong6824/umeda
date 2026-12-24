import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {
  BookReaderTheme,
  EpubFontFamily,
  EpubLayoutMode,
  PdfDisplayMode,
} from '../../modules/umeda-book-reader/src';

export interface BookReaderPrefs {
  pdfDisplayMode: PdfDisplayMode;
  epubLayoutMode: EpubLayoutMode;
  theme: 'auto' | BookReaderTheme;
  epubFontFamily: EpubFontFamily;
  epubFontSize: number;
  epubLineHeight: number;
}

const PREFS_STORAGE_KEY = 'umeda.bookshelf.reader-prefs.v2';
const LEGACY_PREFS_STORAGE_KEY = 'umeda.bookshelf.reader-prefs.v1';

export const DEFAULT_READER_PREFS: BookReaderPrefs = {
  pdfDisplayMode: 'continuous',
  epubLayoutMode: 'scrolled',
  theme: 'auto',
  epubFontFamily: 'serif',
  epubFontSize: 18,
  epubLineHeight: 1.75,
};

export function resolveEffectiveReaderTheme(
  pref: BookReaderPrefs['theme'],
  appMode: 'light' | 'dark',
): BookReaderTheme {
  if (pref === 'auto') return appMode === 'dark' ? 'dark' : 'paper';
  return pref;
}

export function useBookReaderPrefs() {
  const [prefs, setPrefs] = useState<BookReaderPrefs>(DEFAULT_READER_PREFS);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const v2Raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
      const raw = v2Raw ?? await AsyncStorage.getItem(LEGACY_PREFS_STORAGE_KEY);
      if (!alive || !raw) return;
      try {
        const parsed = JSON.parse(raw) as Partial<BookReaderPrefs>;
        setPrefs((prev) => ({
          pdfDisplayMode: parsed.pdfDisplayMode === 'singlePage' || parsed.pdfDisplayMode === 'twoUp' ? parsed.pdfDisplayMode : prev.pdfDisplayMode,
          // v1 defaulted EPUB to paginated; only persist paginated when chosen on v2+.
          epubLayoutMode: v2Raw
            ? (parsed.epubLayoutMode === 'paginated' ? 'paginated' : 'scrolled')
            : 'scrolled',
          theme: parsed.theme === 'paper' || parsed.theme === 'white' || parsed.theme === 'sepia' || parsed.theme === 'dark' || parsed.theme === 'auto' ? parsed.theme : prev.theme,
          epubFontFamily: parsed.epubFontFamily === 'sans' || parsed.epubFontFamily === 'hei' || parsed.epubFontFamily === 'serif' ? parsed.epubFontFamily : prev.epubFontFamily,
          epubFontSize: typeof parsed.epubFontSize === 'number' ? Math.min(28, Math.max(13, parsed.epubFontSize)) : prev.epubFontSize,
          epubLineHeight: typeof parsed.epubLineHeight === 'number' ? Math.min(2.2, Math.max(1.35, parsed.epubLineHeight)) : prev.epubLineHeight,
        }));
      } catch {
        // Keep defaults on corrupt storage.
      }
    })().catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const updatePrefs = useCallback((patch: Partial<BookReaderPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      void AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  return { prefs, updatePrefs };
}
