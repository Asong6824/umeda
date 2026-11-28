import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

// Same worker the app's own PDF preview uses; set before the workbench adapters load.
pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
export * from '@cindy/kos-workbench/reader/runtime';
