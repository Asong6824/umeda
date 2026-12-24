import { getDocument } from 'pdfjs-dist';
import ePub from 'epubjs';

/** Archived cover only. Never use an external cover URL or load the book's scripted content. */
export async function epubCover(bytes: Uint8Array): Promise<{ url: string; release(): void }> {
  const book = ePub('', { replacements: 'blobUrl' });
  try {
    await book.open(bytes.slice().buffer);
    await book.ready;
    if (!book.archived) throw new Error('EPUB_COVER_UNAVAILABLE');
    const url = await book.coverUrl();
    if (!url?.startsWith('blob:')) throw new Error('EPUB_COVER_UNAVAILABLE');
    return { url, release: () => book.destroy() };
  } catch (error) { book.destroy(); throw error; }
}

/** A transient, lazy page render. Original bytes remain in the host's existing cache. */
export async function mountPdfPreview(
  source: Uint8Array | { url: string; length?: number },
  canvas: HTMLCanvasElement,
  pageNumber: number,
  current: () => boolean,
) {
  const loading = source instanceof Uint8Array
    ? getDocument({ data: source.slice().buffer })
    : getDocument({
      url: source.url,
      ...(source.length && source.length > 0 ? { length: source.length } : {}),
      rangeChunkSize: 256 * 1024,
      disableAutoFetch: true,
      disableStream: true,
    });
  let pdf: Awaited<typeof loading.promise> | undefined;
  try {
    pdf = await loading.promise;
    if (!current()) { await pdf.destroy(); return () => {}; }
    if (pageNumber > pdf.numPages) throw new Error('PREVIEW_PAGE_OUT_OF_RANGE');
    const page = await pdf.getPage(Math.max(1, pageNumber));
    const viewport = page.getViewport({ scale: 1 });
    const scaled = page.getViewport({ scale: 560 / viewport.width });
    canvas.width = Math.ceil(scaled.width); canvas.height = Math.ceil(scaled.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('PREVIEW_CANVAS_UNAVAILABLE');
    const render = page.render({ canvas, canvasContext: context, viewport: scaled });
    await render.promise;
    canvas.dataset.previewReady = 'true';
    if (!current()) { await pdf.destroy(); return () => {}; }
    return () => { void pdf!.destroy(); delete canvas.dataset.previewReady; canvas.width = 0; canvas.height = 0; };
  } catch (error) { await (pdf?.destroy() ?? loading.destroy()); throw error; }
}
