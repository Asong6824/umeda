import * as pdfjsModule from 'pdfjs-dist';
// A host page may already own the shared pdf.js worker setting; never replace it.
if (!pdfjsModule.GlobalWorkerOptions.workerSrc) pdfjsModule.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
const loadPdfJs = async () => pdfjsModule;
type TFile = { path: string };
type StreamDescriptor = { url: string; length?: number };
type App = { vault: { readBinary(file: TFile): Promise<ArrayBuffer>; streamUrl?(file: TFile): Promise<StreamDescriptor | null> } };
import type {
  ReaderAdapter,
  ReaderAdapterHandle,
  ReaderAdapterMount,
  ReaderSearchResult,
  ReaderTocItem,
} from '../model';
import { readerContextText, readerSearchMatches } from '../model';
import { selectionWithin } from './selection';

interface PdfRenderTask {
  promise: Promise<void>;
  cancel(): void;
}

interface PdfViewport {
  width: number;
  height: number;
  scale?: number;
  [key: string]: unknown;
}

interface PdfPage {
  getViewport(options: { scale: number }): PdfViewport;
  getTextContent(): Promise<unknown>;
  render(options: Record<string, unknown>): PdfRenderTask;
}

interface PdfDocument {
  numPages: number;
  getPage(page: number): Promise<PdfPage>;
  getOutline?(): Promise<PdfOutline[] | null>;
  getDestination?(name: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
  destroy(): Promise<void>;
}

interface PdfOutline {
  title?: string;
  dest?: string | unknown[];
  items?: PdfOutline[];
}

interface PdfJs {
  getDocument(options: { data: ArrayBuffer } | { url: string; length?: number; rangeChunkSize?: number; disableAutoFetch?: boolean; disableStream?: boolean }): { promise: Promise<PdfDocument>; destroy?(): Promise<void> };
  TextLayer?: new (options: Record<string, unknown>) => { render(): Promise<void> };
  renderTextLayer?: (options: Record<string, unknown>) => { promise?: Promise<void> } | Promise<void>;
}

interface PdfPageView {
  pageNumber: number;
  shell: HTMLDivElement;
  canvas: HTMLCanvasElement;
  textLayer: HTMLDivElement;
  annotationLayer: HTMLDivElement;
  aspectRatio: number;
  renderTask: PdfRenderTask | null;
  renderPromise: Promise<void> | null;
  renderVersion: number;
  rendered: boolean;
  renderedWidth: number | null;
}

interface PdfTextContent { items?: Array<{ str?: string }> }

const RENDER_BEHIND = 2;
const RENDER_AHEAD = 3;
const KEEP_DISTANCE = 5;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const MAX_FIT_WIDTH = 1000;
const MAX_CANVAS_PIXELS = 8_000_000;
const ZOOM_RERENDER_DELAY_MS = 140;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const result = document.createElement(tag);
  result.className = className;
  return result;
}

function cancellationError(error: unknown): boolean {
  return error instanceof Error && /cancel/i.test(`${error.name} ${error.message}`);
}

export class PdfReaderAdapter implements ReaderAdapter {
  readonly kind = 'pdf' as const;

  constructor(private readonly app: App, private readonly file: TFile) {}

  async mount(input: ReaderAdapterMount): Promise<ReaderAdapterHandle> {
    const scroller = input.scrollContainer;
    const pdfjs = await loadPdfJs() as unknown as PdfJs;
    const stream = await this.app.vault.streamUrl?.(this.file).catch(() => null) ?? null;
    const loadingTask = stream?.url
      ? pdfjs.getDocument({
        url: stream.url,
        ...(stream.length && stream.length > 0 ? { length: stream.length } : {}),
        rangeChunkSize: 256 * 1024,
        disableAutoFetch: true,
        disableStream: true,
      })
      : pdfjs.getDocument({ data: await this.app.vault.readBinary(this.file) });
    const pdf = await loadingTask.promise;
    const initialPage = Math.min(
      pdf.numPages,
      Math.max(1, Number.parseInt(input.initialLocation?.replace(/^page:/, '') ?? '1', 10) || 1),
    );
    const firstPage = await pdf.getPage(1);
    const firstViewport = firstPage.getViewport({ scale: 1 });
    const defaultAspectRatio = firstViewport.width / firstViewport.height;
    const stage = element('div', 'kos-reader-pdf-stage');
    const pageViews: PdfPageView[] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const shell = element('div', 'kos-reader-pdf-page');
      shell.dataset.page = String(pageNumber);
      shell.setAttribute('aria-label', `第 ${pageNumber} 页`);
      const canvas = element('canvas', 'kos-reader-pdf-canvas');
      canvas.hidden = true;
      const textLayer = element('div', 'kos-reader-pdf-text-layer');
      const annotationLayer = element('div', 'kos-reader-pdf-annotation-layer');
      shell.append(canvas, textLayer, annotationLayer);
      stage.append(shell);
      pageViews.push({
        pageNumber,
        shell,
        canvas,
        textLayer,
        annotationLayer,
        aspectRatio: defaultAspectRatio,
        renderTask: null,
        renderPromise: null,
        renderVersion: 0,
        rendered: false,
        renderedWidth: null,
      });
    }
    input.container.append(stage);

    let pageNumber = initialPage;
    let zoom = 1;
    let closed = false;
    let toc: ReaderTocItem[] = [];
    let observedWidth = 0;
    let scrollFrame: number | null = null;
    let resizeFrame: number | null = null;
    let zoomRerenderTimer: ReturnType<typeof setTimeout> | null = null;
    let positionedTop: number | null = null;
    let annotations = input.annotations ?? [];
    const pageText = new Map<number, string>();

    const clampZoom = (value: number) => {
      if (!Number.isFinite(value)) return zoom;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 1000) / 1000));
    };
    const baseWidth = () => {
      const gutter = scroller.closest('.document-reader[data-immersive="true"]') ? 16 : 40;
      return Math.min(MAX_FIT_WIDTH, Math.max(120, scroller.clientWidth - gutter));
    };
    const targetWidth = () => baseWidth() * zoom;
    const viewportFor = (page: PdfPage, renderBaseWidth = baseWidth(), renderZoom = zoom) => {
      const base = page.getViewport({ scale: 1 });
      const width = renderBaseWidth * renderZoom;
      const scale = Math.max(0.1, width / Math.max(1, base.width));
      return { base, viewport: page.getViewport({ scale }) };
    };
    const layoutView = (view: PdfPageView) => {
      const width = targetWidth();
      const height = width / view.aspectRatio;
      view.shell.style.width = `${width}px`;
      view.shell.style.height = `${height}px`;
      if (!view.canvas.hidden) {
        view.canvas.style.width = `${width}px`;
        view.canvas.style.height = `${height}px`;
      }
      if (view.renderedWidth !== null && Math.abs(view.renderedWidth - width) > 0.5) {
        const ratio = width / view.renderedWidth;
        view.textLayer.style.transform = `scale(${ratio})`;
      } else {
        view.textLayer.style.width = `${width}px`;
        view.textLayer.style.height = `${height}px`;
        view.textLayer.style.transform = '';
      }
    };
    const layoutViews = () => pageViews.forEach(layoutView);

    const emit = () => input.onState({
      location: `page:${pageNumber}`,
      progress: pdf.numPages > 0 ? pageNumber / pdf.numPages : null,
      positionLabel: `${pageNumber} / ${pdf.numPages}`,
      canPrevious: pageNumber > 1,
      canNext: pageNumber < pdf.numPages,
      toc,
      zoom,
    });

    const renderAnnotations = (view: PdfPageView) => {
      view.annotationLayer.replaceChildren();
      for (const annotation of annotations) {
        if (annotation.anchor.format !== 'pdf' || annotation.anchor.page !== view.pageNumber) continue;
        for (const rect of annotation.anchor.rects) {
          const highlight = element('button', `kos-reader-pdf-highlight is-${annotation.color}`);
          highlight.type = 'button';
          highlight.dataset.annotationId = annotation.id;
          highlight.title = annotation.note || annotation.text;
          highlight.style.left = `${rect.x * 100}%`;
          highlight.style.top = `${rect.y * 100}%`;
          highlight.style.width = `${rect.width * 100}%`;
          highlight.style.height = `${rect.height * 100}%`;
          view.annotationLayer.append(highlight);
        }
      }
    };

    const textForPage = async (pageToRead: number, page?: PdfPage): Promise<string> => {
      const cached = pageText.get(pageToRead);
      if (cached !== undefined) return cached;
      const content = await (page ?? await pdf.getPage(pageToRead)).getTextContent() as PdfTextContent;
      const text = (content.items ?? []).map((item) => item.str ?? '').join(' ').replace(/\s+/g, ' ').trim();
      pageText.set(pageToRead, text);
      return text;
    };

    const renderText = async (view: PdfPageView, textContent: PdfTextContent, viewport: PdfViewport, version: number) => {
      if (closed || version !== view.renderVersion) return;
      pageText.set(view.pageNumber, (textContent.items ?? []).map((item) => item.str ?? '').join(' ').replace(/\s+/g, ' ').trim());
      view.textLayer.replaceChildren();
      const scaleFactor = typeof viewport.scale === 'number' && viewport.scale > 0 ? viewport.scale : 1;
      view.textLayer.style.setProperty('--scale-factor', String(scaleFactor));
      view.textLayer.style.setProperty('--total-scale-factor', String(scaleFactor));
      if (pdfjs.TextLayer) {
        const layer = new pdfjs.TextLayer({ textContentSource: textContent, container: view.textLayer, viewport });
        await layer.render();
      } else if (pdfjs.renderTextLayer) {
        const task = pdfjs.renderTextLayer({ textContent, container: view.textLayer, viewport, textDivs: [] });
        if (task instanceof Promise) await task;
        else if (task.promise) await task.promise;
      }
    };

    const clearView = (view: PdfPageView) => {
      if (!view.rendered && !view.renderPromise) return;
      view.renderVersion += 1;
      view.renderTask?.cancel();
      view.renderTask = null;
      view.renderPromise = null;
      view.rendered = false;
      view.renderedWidth = null;
      view.canvas.hidden = true;
      view.canvas.width = 1;
      view.canvas.height = 1;
      view.canvas.style.width = '';
      view.canvas.style.height = '';
      view.textLayer.style.transform = '';
      view.textLayer.replaceChildren();
      view.annotationLayer.replaceChildren();
    };

    const renderView = (view: PdfPageView, force = false): Promise<void> => {
      if (closed) return Promise.resolve();
      const desiredWidth = targetWidth();
      const upToDate = view.rendered && view.renderedWidth !== null && Math.abs(view.renderedWidth - desiredWidth) <= 1;
      if (!force && upToDate) return Promise.resolve();
      if (!force && view.renderPromise) return view.renderPromise;
      if (force) {
        // Cancel an outdated in-flight render without blanking the currently visible page.
        view.renderTask?.cancel();
        view.renderTask = null;
        view.renderPromise = null;
      }
      const version = ++view.renderVersion;
      const renderZoom = zoom;
      const renderBaseWidth = baseWidth();
      view.renderPromise = (async () => {
        const page = await pdf.getPage(view.pageNumber);
        if (closed || version !== view.renderVersion) return;
        const { base, viewport } = viewportFor(page, renderBaseWidth, renderZoom);
        view.aspectRatio = base.width / base.height;
        const rawDpr = Math.min(window.devicePixelRatio || 1, 2);
        const area = Math.max(1, viewport.width * viewport.height);
        const budgetRatio = Math.sqrt(MAX_CANVAS_PIXELS / area);
        const pixelRatio = Math.max(0.25, Math.min(rawDpr, budgetRatio));

        const nextCanvas = view.rendered ? element('canvas', 'kos-reader-pdf-canvas') : view.canvas;
        nextCanvas.width = Math.max(1, Math.floor(viewport.width * pixelRatio));
        nextCanvas.height = Math.max(1, Math.floor(viewport.height * pixelRatio));
        nextCanvas.style.width = `${viewport.width}px`;
        nextCanvas.style.height = `${viewport.height}px`;
        nextCanvas.hidden = false;
        const context = nextCanvas.getContext('2d');
        if (!context) throw new Error('无法创建 PDF Canvas。');
        const textPromise = page.getTextContent() as Promise<PdfTextContent>;
        const renderTask = page.render({
          canvasContext: context,
          viewport,
          transform: pixelRatio === 1 ? undefined : [pixelRatio, 0, 0, pixelRatio, 0, 0],
        });
        view.renderTask = renderTask;
        if (!view.rendered) {
          view.shell.style.width = `${viewport.width}px`;
          view.shell.style.height = `${viewport.height}px`;
          view.textLayer.style.width = `${viewport.width}px`;
          view.textLayer.style.height = `${viewport.height}px`;
          view.textLayer.style.transform = '';
        }
        const [, textContent] = await Promise.all([renderTask.promise, textPromise]);
        if (closed || version !== view.renderVersion) {
          if (nextCanvas !== view.canvas) {
            nextCanvas.width = 1;
            nextCanvas.height = 1;
          }
          return;
        }
        if (nextCanvas !== view.canvas) {
          const prevCanvas = view.canvas;
          prevCanvas.replaceWith(nextCanvas);
          prevCanvas.width = 1;
          prevCanvas.height = 1;
          view.canvas = nextCanvas;
        }
        view.rendered = true;
        await renderText(view, textContent, viewport, version);
        if (!closed && version === view.renderVersion) {
          view.renderedWidth = viewport.width;
          view.textLayer.style.width = `${viewport.width}px`;
          view.textLayer.style.height = `${viewport.height}px`;
          layoutView(view);
          renderAnnotations(view);
        }
      })().catch((error: unknown) => {
        if (!closed && version === view.renderVersion && !cancellationError(error)) throw error;
      }).finally(() => {
        if (version === view.renderVersion) {
          view.renderTask = null;
          view.renderPromise = null;
        }
      });
      return view.renderPromise;
    };

    const renderWindow = () => {
      const first = Math.max(1, pageNumber - RENDER_BEHIND);
      const last = Math.min(pdf.numPages, pageNumber + RENDER_AHEAD);
      for (let page = first; page <= last; page += 1) {
        void renderView(pageViews[page - 1]).catch(() => undefined);
      }
      for (const view of pageViews) {
        if (Math.abs(view.pageNumber - pageNumber) > KEEP_DISTANCE) clearView(view);
      }
    };

    const setCurrentPage = (next: number) => {
      const normalized = Math.min(pdf.numPages, Math.max(1, next));
      if (normalized === pageNumber) {
        renderWindow();
        return;
      }
      pageNumber = normalized;
      input.onSelection(null);
      emit();
      renderWindow();
    };

    const pageAtScrollPosition = () => {
      const frame = scroller.getBoundingClientRect();
      const viewportTop = frame.top + scroller.clientTop;
      // A short final page may never reach the reading marker, even at the end.
      if (scroller.scrollTop > 0 && scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1) return pdf.numPages;
      const marker = viewportTop + Math.min(180, scroller.clientHeight * 0.3);
      let nearest = pageViews[0];
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const view of pageViews) {
        const { top, bottom } = view.shell.getBoundingClientRect();
        if (marker >= top && marker < bottom) return view.pageNumber;
        const distance = Math.min(Math.abs(marker - top), Math.abs(marker - bottom));
        if (distance < nearestDistance) {
          nearest = view;
          nearestDistance = distance;
        }
      }
      return nearest.pageNumber;
    };

    const onScroll = () => {
      if (scrollFrame !== null) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = null;
        if (closed || !stage.isConnected || scroller.scrollTop === positionedTop) return;
        positionedTop = null;
        setCurrentPage(pageAtScrollPosition());
      });
    };

    const onSelectionChange = () => {
      const selection = input.container.ownerDocument.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        input.onSelection(null);
        return;
      }
      const node = selection.getRangeAt(0).commonAncestorContainer;
      const origin = node.nodeType === 3 ? node.parentElement : node as Element;
      const pageShell = origin?.closest<HTMLElement>('.kos-reader-pdf-page');
      const selectedPage = Number.parseInt(pageShell?.dataset.page ?? '', 10);
      const view = Number.isFinite(selectedPage) ? pageViews[selectedPage - 1] : undefined;
      if (!view) {
        input.onSelection(null);
        return;
      }
      const value = selectionWithin(view.textLayer, `page:${selectedPage}`, `第 ${selectedPage} 页`);
      if (!value) {
        input.onSelection(null);
        return;
      }
      const shellRect = view.shell.getBoundingClientRect();
      const rects = [...selection.getRangeAt(0).getClientRects()]
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => ({
          x: Math.max(0, (rect.left - shellRect.left) / shellRect.width),
          y: Math.max(0, (rect.top - shellRect.top) / shellRect.height),
          width: Math.min(1, rect.width / shellRect.width),
          height: Math.min(1, rect.height / shellRect.height),
        }));
      input.onSelection({ ...value, anchor: { format: 'pdf', page: selectedPage, rects, quote: value.text } });
    };
    input.container.ownerDocument.addEventListener('selectionchange', onSelectionChange);

    const destinationPage = async (dest: string | unknown[]): Promise<number | null> => {
      const explicit = typeof dest === 'string' ? await pdf.getDestination?.(dest) : dest;
      const ref = explicit?.[0];
      if (typeof ref === 'number') return ref + 1;
      if (ref && pdf.getPageIndex) return (await pdf.getPageIndex(ref)) + 1;
      return null;
    };

    const buildOutline = async (): Promise<ReaderTocItem[]> => {
      const outline = await pdf.getOutline?.();
      if (!outline) return [];
      const result: ReaderTocItem[] = [];
      const visit = async (items: PdfOutline[], depth: number) => {
        for (let index = 0; index < items.length; index += 1) {
          const item = items[index];
          const page = item.dest ? await destinationPage(item.dest) : null;
          if (page) result.push({ id: `${depth}-${index}-${page}`, label: item.title?.trim() || `第 ${page} 页`, target: String(page), depth });
          if (item.items?.length) await visit(item.items, depth + 1);
        }
      };
      await visit(outline, 0);
      return result;
    };

    const positionPage = (target: number) => {
      if (closed || !stage.isConnected) return;
      const top = pageViews[target - 1].shell.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
      scroller.scrollTop += top - 20;
      // Don't treat our own jump or reflow as reading a different page.
      positionedTop = scroller.scrollTop;
    };

    const scrollToPage = async (next: number) => {
      if (closed || !stage.isConnected) return;
      const target = Math.min(pdf.numPages, Math.max(1, next));
      positionPage(target);
      setCurrentPage(target);
    };

    const findAnchorView = (clientY: number) => {
      let nearest = pageViews[pageNumber - 1] ?? pageViews[0];
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const view of pageViews) {
        const { top, bottom } = view.shell.getBoundingClientRect();
        if (clientY >= top && clientY < bottom) return view;
        const distance = Math.min(Math.abs(clientY - top), Math.abs(clientY - bottom));
        if (distance < nearestDistance) {
          nearest = view;
          nearestDistance = distance;
        }
      }
      return nearest;
    };

    const scheduleZoomRerender = (immediate: boolean) => {
      if (zoomRerenderTimer !== null) {
        clearTimeout(zoomRerenderTimer);
        zoomRerenderTimer = null;
      }
      const flush = () => {
        zoomRerenderTimer = null;
        if (closed || !stage.isConnected) return;
        const first = Math.max(1, pageNumber - RENDER_BEHIND);
        const last = Math.min(pdf.numPages, pageNumber + RENDER_AHEAD);
        for (let page = first; page <= last; page += 1) {
          void renderView(pageViews[page - 1], true).catch(() => undefined);
        }
      };
      if (immediate) flush();
      else zoomRerenderTimer = setTimeout(flush, ZOOM_RERENDER_DELAY_MS);
    };

    const applyZoom = (nextValue: number, focalX?: number, focalY?: number, immediateRerender = false) => {
      if (closed || !stage.isConnected) return;
      const nextZoom = clampZoom(nextValue);
      if (Math.abs(nextZoom - zoom) < 0.0005) return;

      const scrollerRect = scroller.getBoundingClientRect();
      const hasViewport = scrollerRect.width > 0 && scrollerRect.height > 0;
      const clientX = focalX ?? (scrollerRect.left + scrollerRect.width / 2);
      const clientY = focalY ?? (scrollerRect.top + scrollerRect.height / 2);
      const anchorView = hasViewport ? findAnchorView(clientY) : null;
      const beforeRect = anchorView?.shell.getBoundingClientRect() ?? null;
      const canAnchor = Boolean(
        anchorView && beforeRect && beforeRect.width > 0 && beforeRect.height > 0,
      );
      const relX = canAnchor ? (clientX - beforeRect!.left) / beforeRect!.width : 0.5;
      const relY = canAnchor ? (clientY - beforeRect!.top) / beforeRect!.height : 0;

      zoom = nextZoom;
      layoutViews();

      if (canAnchor && anchorView) {
        const afterRect = anchorView.shell.getBoundingClientRect();
        if (afterRect.width > 0 && afterRect.height > 0) {
          const targetX = afterRect.left + relX * afterRect.width;
          const targetY = afterRect.top + relY * afterRect.height;
          scroller.scrollLeft += targetX - clientX;
          scroller.scrollTop += targetY - clientY;
          positionedTop = scroller.scrollTop;
        }
      }

      emit();
      scheduleZoomRerender(immediateRerender);
    };

    // macOS trackpad two-finger pinch fires WheelEvent with ctrlKey=true in Chromium/Electron;
    // Cmd/Ctrl + wheel also zooms cleanly around the pointer.
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey) || event.deltaY === 0) return;
      event.preventDefault();
      const unitScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (scroller.clientHeight || 400) : 1;
      const dy = Math.max(-80, Math.min(80, event.deltaY * unitScale));
      const sensitivity = event.ctrlKey && event.deltaMode === 0 ? 0.01 : 0.0025;
      applyZoom(zoom * Math.exp(-dy * sensitivity), event.clientX, event.clientY, false);
    };

    // WebKit/Safari trackpad & touch pinch fallback (no-op on Chromium).
    let gestureStartZoom = 1;
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      gestureStartZoom = zoom;
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const ge = event as Event & { scale?: number; clientX?: number; clientY?: number };
      if (typeof ge.scale !== 'number' || !Number.isFinite(ge.scale) || ge.scale <= 0) return;
      applyZoom(gestureStartZoom * ge.scale, ge.clientX, ge.clientY, false);
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      scheduleZoomRerender(true);
    };

    const resizeObserver = new ResizeObserver(() => {
      const width = scroller.clientWidth;
      if (closed || !stage.isConnected || width <= 0 || Math.abs(width - observedWidth) < 1 || resizeFrame !== null) return;
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = null;
        if (closed || !stage.isConnected) return;
        observedWidth = scroller.clientWidth;
        layoutViews();
        positionPage(pageNumber);
        for (const view of pageViews) {
          if (Math.abs(view.pageNumber - pageNumber) > KEEP_DISTANCE) clearView(view);
        }
        scheduleZoomRerender(true);
      });
    });

    const detachListeners = () => {
      resizeObserver.disconnect();
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('wheel', onWheel);
      scroller.removeEventListener('gesturestart', onGestureStart);
      scroller.removeEventListener('gesturechange', onGestureChange);
      scroller.removeEventListener('gestureend', onGestureEnd);
      input.container.ownerDocument.removeEventListener('selectionchange', onSelectionChange);
      if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame);
      if (resizeFrame !== null) window.cancelAnimationFrame(resizeFrame);
      if (zoomRerenderTimer !== null) clearTimeout(zoomRerenderTimer);
    };

    layoutViews();
    observedWidth = scroller.clientWidth;
    resizeObserver.observe(scroller);
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('wheel', onWheel, { passive: false });
    scroller.addEventListener('gesturestart', onGestureStart, { passive: false });
    scroller.addEventListener('gesturechange', onGestureChange, { passive: false });
    scroller.addEventListener('gestureend', onGestureEnd, { passive: false });
    try {
      await renderView(pageViews[pageNumber - 1]);
      positionPage(pageNumber);
      emit();
      renderWindow();
      void buildOutline().then((items) => {
        if (!closed && items.length) {
          toc = items;
          emit();
        }
      }).catch(() => undefined);
    } catch (error) {
      closed = true;
      detachListeners();
      for (const view of pageViews) clearView(view);
      input.container.replaceChildren();
      await pdf.destroy();
      await loadingTask.destroy?.();
      throw error;
    }

    return {
      previous: () => scrollToPage(pageNumber - 1),
      next: () => scrollToPage(pageNumber + 1),
      goTo: (target) => {
        const annotation = target.startsWith('annotation:') ? annotations.find((item) => item.id === target.slice(11)) : undefined;
        const value = annotation?.anchor.format === 'pdf'
          ? annotation.anchor.page
          : Number.parseInt(target.replace(/^page:/, ''), 10);
        return scrollToPage(value || pageNumber);
      },
      search: async (query) => {
        const results: ReaderSearchResult[] = [];
        for (let current = 1; current <= pdf.numPages && results.length < 100; current += 1) {
          results.push(...readerSearchMatches(
            await textForPage(current), query, `page:${current}`, `第 ${current} 页`, `pdf:${current}`, 100 - results.length,
          ));
        }
        return results;
      },
      setAnnotations: (next) => {
        annotations = next;
        for (const view of pageViews) if (view.rendered) renderAnnotations(view);
      },
      getContext: async () => ({
        location: `page:${pageNumber}`,
        positionLabel: `第 ${pageNumber} 页`,
        text: readerContextText(await textForPage(pageNumber)),
      }),
      setZoom: (nextZoom) => {
        applyZoom(nextZoom, undefined, undefined, true);
      },
      close: async () => {
        closed = true;
        detachListeners();
        input.onSelection(null);
        for (const view of pageViews) clearView(view);
        input.container.replaceChildren();
        await pdf.destroy();
        await loadingTask.destroy?.();
      },
    };
  }
}
