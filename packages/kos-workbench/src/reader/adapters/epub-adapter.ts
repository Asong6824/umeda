import ePub from 'epubjs';
import type { Contents, NavItem, Location } from 'epubjs';
type TFile = { path: string };
type App = { vault: { readBinary(file: TFile): Promise<ArrayBuffer>; epubBaseUrl?(file: TFile): Promise<string | null> } };
import type {
  ReaderAdapter,
  ReaderAdapterHandle,
  ReaderAdapterMount,
  ReaderSearchResult,
  ReaderTocItem,
} from '../model';
import { clampReaderProgress } from '../model';
import { readerContextText, readerSelectionFromText } from '../model';

const EPUB_HIGHLIGHT_COLORS = {
  yellow: 'rgba(255, 220, 80, .42)',
  red: 'rgba(215, 25, 32, .30)',
  blue: 'rgba(56, 132, 255, .30)',
  green: 'rgba(42, 166, 101, .30)',
} as const;

function flattenToc(items: NavItem[], depth = 0, result: ReaderTocItem[] = []): ReaderTocItem[] {
  for (const item of items) {
    result.push({ id: item.id || item.href, label: item.label.trim(), target: item.href, depth });
    if (item.subitems?.length) flattenToc(item.subitems, depth + 1, result);
  }
  return result;
}

export class EpubReaderAdapter implements ReaderAdapter {
  readonly kind = 'epub' as const;

  constructor(private readonly app: App, private readonly file: TFile) {}

  async mount(input: ReaderAdapterMount): Promise<ReaderAdapterHandle> {
    const baseUrl = await this.app.vault.epubBaseUrl?.(this.file).catch(() => null) ?? null;
    const book = baseUrl
      ? ePub(baseUrl)
      : ePub(await this.app.vault.readBinary(this.file), { replacements: 'base64' });
    if (baseUrl) {
      // Desktop CSP keeps `base-uri 'self'` and `style-src 'self' 'unsafe-inline'` locked down;
      // deregister epubjs's built-in `replaceBase` hook BEFORE chapters parse (avoiding console
      // CSP errors during locations generation and rendering), then resolve chapter assets
      // against `section.url` and inline stylesheets fetched over the custom protocol.
      const contentHook = book.spine.hooks.content as unknown as {
        hooks?: Array<(...args: unknown[]) => unknown>;
        deregister?: (fn: (...args: unknown[]) => unknown) => void;
      };
      for (const fn of [...(contentHook.hooks ?? [])]) {
        if (fn.name === 'replaceBase' || /createElement\(["']base["']\)/.test(String(fn))) {
          contentHook.deregister?.(fn);
        }
      }
      const cssCache = new Map<string, Promise<string>>();
      const baseOriginAndPrefix = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
      const loadCss = (absUrl: string): Promise<string> => {
        const cached = cssCache.get(absUrl);
        if (cached) return cached;
        const job = fetch(absUrl)
          .then((res) => (res.ok ? res.text() : ''))
          .then((css) => css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, quote: string, raw: string) => {
            const trimmed = raw.trim();
            if (!trimmed || /^(?:data:|blob:|https?:|umeda-book:|#)/i.test(trimmed)) return full;
            try {
              const resolved = new URL(trimmed, absUrl).toString();
              return `url(${quote}${resolved}${quote})`;
            } catch {
              return full;
            }
          }))
          .catch(() => '');
        cssCache.set(absUrl, job);
        return job;
      };
      book.spine.hooks.content.register(async (doc: Document, section: { url?: string }) => {
        const sectionUrl = section?.url;
        if (!doc || !sectionUrl) return;
        for (const baseEl of Array.from(doc.querySelectorAll('base'))) {
          const href = baseEl.getAttribute('href') ?? '';
          if (href && !href.startsWith(window.location.origin)) baseEl.remove();
        }
        const resolveAttr = (el: Element, attr: string) => {
          const raw = el.getAttribute(attr);
          if (!raw || /^(?:data:|blob:|https?:|umeda-book:|mailto:|#)/i.test(raw.trim())) return;
          try {
            el.setAttribute(attr, new URL(raw.trim(), sectionUrl).toString());
          } catch {
            // Keep invalid attribute untouched.
          }
        };
        for (const el of Array.from(doc.querySelectorAll('img[src], source[src], audio[src], video[src]'))) {
          resolveAttr(el, 'src');
        }
        for (const el of Array.from(doc.querySelectorAll('image'))) {
          if (el.hasAttribute('href')) resolveAttr(el, 'href');
          if (el.hasAttribute('xlink:href')) resolveAttr(el, 'xlink:href');
        }
        for (const link of Array.from(doc.querySelectorAll('a[href]'))) {
          const raw = link.getAttribute('href')?.trim() ?? '';
          if (!raw || raw.startsWith('#') || /^(?:https?:|mailto:|tel:|data:)/i.test(raw)) continue;
          try {
            const resolved = new URL(raw, sectionUrl).toString();
            if (resolved.startsWith(baseOriginAndPrefix)) {
              link.setAttribute('href', resolved.slice(baseOriginAndPrefix.length));
            }
          } catch {
            // Keep untouched.
          }
        }
        const styleLinks = Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'));
        await Promise.all(styleLinks.map(async (link) => {
          const raw = link.getAttribute('href')?.trim() ?? '';
          if (!raw) return;
          try {
            const absUrl = new URL(raw, sectionUrl).toString();
            if (!absUrl.startsWith(baseOriginAndPrefix)) return;
            const css = await loadCss(absUrl);
            if (css) {
              const style = doc.createElement('style');
              style.textContent = css;
              link.replaceWith(style);
            } else {
              link.remove();
            }
          } catch {
            // Ignore malformed stylesheet links.
          }
        }));
      });
    }
    await book.ready;
    const navigation = await book.loaded.navigation;
    const toc = flattenToc(navigation.toc);
    const isPaginated = input.layoutMode === 'paginated';
    const rendition = book.renderTo(input.container, {
      width: '100%',
      height: '100%',
      manager: isPaginated ? 'default' : 'continuous',
      flow: isPaginated ? 'paginated' : 'scrolled',
      spread: 'none',
      allowScriptedContent: false,
    });
    interface ContinuousManagerLike {
      container?: HTMLElement;
      scrollTop?: number;
      scrollLeft?: number;
      scrollBy?: (x: number, y: number, silent?: boolean) => void;
      scrollTo?: (x: number, y: number, silent?: boolean) => void;
      check?: () => Promise<unknown>;
    }
    const getManager = (): ContinuousManagerLike | undefined => (
      (rendition as unknown as { manager?: ContinuousManagerLike }).manager
    );
    if (!isPaginated) {
      // epubjs ContinuousViewManager mutates container.scrollTop in scrollBy/scrollTo
      // without syncing manager.scrollTop before recursive check() runs, which can loop
      // prepending every preceding chapter when opening mid-book. Sync immediately.
      let managerPatched = false;
      const patchManager = () => {
        if (managerPatched) return;
        const manager = getManager();
        if (!manager) return;
        managerPatched = true;
        const origScrollBy = manager.scrollBy?.bind(manager);
        if (origScrollBy) {
          manager.scrollBy = (x: number, y: number, silent?: boolean) => {
            origScrollBy(x, y, silent);
            if (manager.container) {
              manager.scrollTop = manager.container.scrollTop;
              manager.scrollLeft = manager.container.scrollLeft;
            }
          };
        }
        const origScrollTo = manager.scrollTo?.bind(manager);
        if (origScrollTo) {
          manager.scrollTo = (x: number, y: number, silent?: boolean) => {
            origScrollTo(x, y, silent);
            if (manager.container) {
              manager.scrollTop = manager.container.scrollTop;
              manager.scrollLeft = manager.container.scrollLeft;
            }
          };
        }
      };
      rendition.on('started', patchManager);
      patchManager();
      void rendition.started.then(patchManager).catch(() => undefined);
    }
    const getScrollContainer = (): HTMLElement | null => (
      getManager()?.container ?? input.container.querySelector<HTMLElement>('.epub-container')
    );
    const scrollByOffset = async (deltaY: number) => {
      const scroller = getScrollContainer();
      if (!scroller) return;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const targetTop = Math.max(0, Math.min(maxTop, scroller.scrollTop + deltaY));
      if (Math.abs(targetTop - scroller.scrollTop) >= 1) {
        scroller.scrollTop = targetTop;
        const manager = getManager();
        if (manager) manager.scrollTop = scroller.scrollTop;
        void manager?.check?.();
        return;
      }
      const manager = getManager();
      if (manager?.check) {
        await manager.check();
        const expandedMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const expandedTarget = Math.max(0, Math.min(expandedMax, scroller.scrollTop + deltaY));
        if (Math.abs(expandedTarget - scroller.scrollTop) >= 1) {
          scroller.scrollTop = expandedTarget;
          manager.scrollTop = scroller.scrollTop;
          return;
        }
      }
      if (deltaY > 0) await rendition.next();
      else await rendition.prev();
    };
    const stepPage = async (direction: 1 | -1) => {
      input.onSelection(null);
      if (isPaginated) {
        return direction > 0 ? rendition.next() : rendition.prev();
      }
      const scroller = getScrollContainer();
      const step = Math.max(120, Math.round((scroller?.clientHeight || input.container.clientHeight || 600) * 0.85));
      await scrollByOffset(direction * step);
    };
    rendition.themes.default({
      body: {
        color: `${getComputedStyle(input.container).color} !important`,
        background: `${getComputedStyle(input.container).getPropertyValue('--w-bg').trim()} !important`,
        'font-family': `${getComputedStyle(input.container).fontFamily} !important`,
        'line-height': '1.75 !important',
      },
      img: {
        'max-width': '100% !important',
        height: 'auto !important',
      },
      a: { color: `${getComputedStyle(input.container).color} !important`, 'text-decoration': 'underline' },
    });

    // An iframe has its own canvas; a transparent page does not inherit the
    // host's dark surface. Paint both roots from the same semantic token, and
    // forward clean taps / scroll activity so immersive chrome stays responsive.
    const paintPage = (contents: Contents | undefined) => {
      if (!contents?.document?.documentElement) return;
      contents.document.documentElement.style.setProperty('background', getComputedStyle(input.container).getPropertyValue('--w-bg').trim(), 'important');
    };
    const bindGestures = (contents: Contents) => {
      const doc = contents.document;
      let startX = 0;
      let startY = 0;
      let startAt = 0;
      let active = false;
      const onDown = (event: PointerEvent) => {
        if (event.button !== 0 && event.pointerType === 'mouse') return;
        const target = event.target as HTMLElement | null;
        if (target?.closest('a, button, input, select, textarea')) { active = false; return; }
        startX = event.clientX;
        startY = event.clientY;
        startAt = Date.now();
        active = true;
      };
      const onUp = (event: PointerEvent) => {
        if (!active) return;
        active = false;
        const moved = Math.hypot(event.clientX - startX, event.clientY - startY);
        if (moved > 10 || Date.now() - startAt > 450) return;
        if ((contents.window.getSelection()?.toString() ?? '').trim()) return;
        input.onTap?.();
      };
      const onCancel = () => { active = false; };
      const onScroll = () => {
        active = false;
        input.onScrollActivity?.();
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const target = event.target as { closest?: (selector: string) => Element | null } | null;
        if (typeof target?.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"]')) return;
        if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault();
          void stepPage(1);
        } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          void stepPage(-1);
        } else if (event.key === ' ') {
          event.preventDefault();
          void stepPage(event.shiftKey ? -1 : 1);
        } else if (!isPaginated && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          void scrollByOffset(event.key === 'ArrowDown' ? 72 : -72);
        }
      };
      doc.addEventListener('pointerdown', onDown, { passive: true });
      doc.addEventListener('pointerup', onUp, { passive: true });
      doc.addEventListener('pointercancel', onCancel, { passive: true });
      doc.addEventListener('keydown', onKeyDown);
      contents.window.addEventListener('scroll', onScroll, { passive: true });
    };
    rendition.hooks.content.register((contents: Contents) => {
      paintPage(contents);
      bindGestures(contents);
    });
    let themeSignature = '';
    const updateTheme = () => {
      const style = getComputedStyle(input.container);
      const background = style.getPropertyValue('--w-bg').trim();
      const readerFontFamily = style.getPropertyValue('--reader-font-family').trim() || style.fontFamily;
      const readerLineHeight = style.getPropertyValue('--reader-line-height').trim() || '1.75';
      const signature = `${style.color}:${style.fontSize}:${background}:${readerFontFamily}:${readerLineHeight}`; if (signature === themeSignature) return; themeSignature = signature;
      rendition.themes.override('color', style.color, true);
      rendition.themes.override('font-size', style.fontSize, true);
      rendition.themes.override('font-family', readerFontFamily, true);
      rendition.themes.override('line-height', readerLineHeight, true);
      rendition.themes.override('background', background, true);
      const contents = rendition.getContents() as unknown as Contents | Contents[];
      for (const content of Array.isArray(contents) ? contents : [contents]) paintPage(content);
    };
    const themeObserver = new MutationObserver(updateTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    const reader = input.container.closest('.document-reader');
    if (reader) themeObserver.observe(reader, { attributes: true, attributeFilter: ['style'] });
    updateTheme();
    // Desktop injects theme CSS through Electron rather than mutating this document.
    const themeTimer = setInterval(() => { if (document.visibilityState !== 'hidden') updateTheme(); }, 1000);
    let closed = false;
    let lastLocation: Location | null = null;
    let annotations = input.annotations ?? [];
    let renderedAnnotationCfis: string[] = [];
    const renderAnnotations = () => {
      for (const cfi of renderedAnnotationCfis) rendition.annotations.remove(cfi, 'highlight');
      renderedAnnotationCfis = [];
      for (const annotation of annotations) {
        if (annotation.anchor.format !== 'epub') continue;
        const cfi = annotation.anchor.cfiRange;
        rendition.annotations.highlight(cfi, { annotationId: annotation.id }, undefined, 'kos-reader-epub-highlight', {
          fill: EPUB_HIGHLIGHT_COLORS[annotation.color],
          'fill-opacity': '1',
          'mix-blend-mode': 'multiply',
        });
        renderedAnnotationCfis.push(cfi);
      }
    };
    const emit = (location: Location) => {
      lastLocation = location;
      const rawPercentage = typeof location.start.percentage === 'number' && !Number.isNaN(location.start.percentage)
        ? location.start.percentage
        : (book.locations.length() > 0 && location.start.cfi
          ? book.locations.percentageFromCfi(location.start.cfi)
          : null);
      const percentage = clampReaderProgress(rawPercentage);
      input.onState({
        location: location.start.cfi,
        progress: percentage,
        positionLabel: percentage == null ? '' : `${Math.round(percentage * 100)}%`,
        canPrevious: !location.atStart,
        canNext: !location.atEnd,
        toc,
      });
    };
    let hasInitialRelocated = false;
    const onRelocated = (location: Location) => {
      emit(location);
      if (hasInitialRelocated) input.onScrollActivity?.();
      else hasInitialRelocated = true;
    };
    const onSelected = (cfiRange: string, contents: Contents) => {
      const label = lastLocation?.start.percentage == null
        ? 'EPUB 选区'
        : `${Math.round(lastLocation.start.percentage * 100)}%`;
      const value = readerSelectionFromText(contents.window.getSelection()?.toString() ?? '', cfiRange, label);
      input.onSelection(value ? { ...value, anchor: { format: 'epub', cfiRange, quote: value.text } } : null);
    };
    rendition.on('relocated', onRelocated);
    rendition.on('selected', onSelected);

    let lastWidth = input.container.clientWidth;
    let lastHeight = input.container.clientHeight;
    const resizeObserver = new ResizeObserver(() => {
      const width = input.container.clientWidth;
      const height = input.container.clientHeight;
      if (!closed && width > 0 && height > 0 && (width !== lastWidth || height !== lastHeight)) {
        lastWidth = width;
        lastHeight = height;
        rendition.resize(width, height);
      }
    });
    await rendition.display(input.initialLocation || undefined);
    resizeObserver.observe(input.container);
    renderAnnotations();

    void book.locations.generate(1400).then(() => {
      if (!closed && lastLocation) emit(lastLocation);
    }).catch(() => undefined);

    return {
      previous: () => stepPage(-1),
      next: () => stepPage(1),
      goTo: async (target) => {
        input.onSelection(null);
        const annotation = target.startsWith('annotation:') ? annotations.find((item) => item.id === target.slice(11)) : undefined;
        const destination = annotation?.anchor.format === 'epub' ? annotation.anchor.cfiRange : target;
        if (destination.startsWith('epubcfi(')) {
          const section = (book.spine as unknown as { get(value: string): { href?: string } | undefined }).get(destination);
          if (section?.href) await rendition.display(section.href);
        }
        await rendition.display(destination);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        renderAnnotations();
      },
      search: async (query) => {
        const results: ReaderSearchResult[] = [];
        const spine = await book.loaded.spine;
        for (let index = 0; index < spine.length && results.length < 100; index += 1) {
          const section = book.section(index);
          try {
            await section.load(book.load.bind(book));
            const matches = section.find(query) as unknown as Array<{ cfi?: string; excerpt?: string }>;
            for (let matchIndex = 0; matchIndex < matches.length && results.length < 100; matchIndex += 1) {
              const match = matches[matchIndex];
              if (!match.cfi) continue;
              results.push({
                id: `epub:${index}:${matchIndex}`,
                location: match.cfi,
                positionLabel: navigation.get(section.href)?.label?.trim() || `章节 ${index + 1}`,
                excerpt: match.excerpt?.replace(/\s+/g, ' ').trim() || query,
              });
            }
          } finally {
            section.unload();
          }
        }
        return results;
      },
      setAnnotations: (next) => { annotations = next; renderAnnotations(); },
      getContext: async () => {
        const contents = rendition.getContents() as unknown as Contents | Contents[];
        const current = Array.isArray(contents) ? contents[0] : contents;
        return {
          location: lastLocation?.start.cfi ?? '',
          positionLabel: lastLocation?.start.percentage == null ? '当前章节' : `${Math.round(lastLocation.start.percentage * 100)}%`,
          text: readerContextText(current?.document.body?.innerText ?? ''),
        };
      },
      close: () => {
        closed = true;
        resizeObserver.disconnect(); themeObserver.disconnect(); clearInterval(themeTimer);
        rendition.off('relocated', onRelocated);
        rendition.off('selected', onSelected);
        input.onSelection(null);
        rendition.destroy();
        book.destroy();
        input.container.replaceChildren();
      },
    };
  }
}
