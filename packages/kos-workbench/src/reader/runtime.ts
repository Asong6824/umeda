export { PdfReaderAdapter } from './adapters/pdf-adapter';
export { EpubReaderAdapter } from './adapters/epub-adapter';
export { extractBookText } from './extract';
export { mountPdfPreview, epubCover } from './preview';
import * as pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs';
(globalThis as unknown as { pdfjsWorker: unknown }).pdfjsWorker = pdfWorker;
