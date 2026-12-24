import type * as Readers from './runtime';
declare global { interface Window { UmedaReaders?: typeof Readers; UmedaReadersLoader?: () => Promise<typeof Readers> } }
let loading: Promise<typeof Readers> | undefined;

/** Embedded resources stay offline-capable; heavy reader code is compiled only when used. */
export function loadReaders(): Promise<typeof Readers> {
  if (window.UmedaReaders) return Promise.resolve(window.UmedaReaders);
  // Native hosts use ES dynamic `import()`, which is natively memoized in production
  // and hot-reloaded cleanly by Vite in dev; caching our own Promise freezes stale adapters across HMR.
  if (window.UmedaReadersLoader) return Promise.resolve().then(() => window.UmedaReadersLoader!());
  if (loading) return loading;
  const start = new Promise<typeof Readers>((resolve, reject) => {
    const script = document.createElement('script');
    const done = () => { script.remove(); window.UmedaReaders ? resolve(window.UmedaReaders) : reject(new Error('READER_NOT_AVAILABLE')); };
    const embedded = document.getElementById('umeda-reader-code');
    script.onerror = () => { script.remove(); reject(new Error('READER_NOT_AVAILABLE')); };
    if (embedded) {
      try { script.textContent = JSON.parse(embedded.textContent ?? '""'); document.head.append(script); done(); }
      catch (error) { script.remove(); reject(error); }
    } else { script.src = 'reader.js'; script.onload = done; document.head.append(script); }
  });
  // Also clear an executed script that failed to expose the runtime. Clearing
  // inside the executor would be overwritten by the rejected Promise assignment.
  return loading = start.catch(error => { loading = undefined; throw error; });
}
