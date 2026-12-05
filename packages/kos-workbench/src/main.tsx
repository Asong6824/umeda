import { createRoot } from 'react-dom/client';
import { KnowledgeApp } from './ui/KnowledgeApp';
import { createHost, flushBeforeLeave } from './host';
import { LibraryClient } from './library/client';
import type { WorkbenchSnapshot } from './library/service';
import { setLocale } from './messages';

// Embedded Mobile and QA entry; Desktop imports KnowledgeApp directly.
const boot = window.__UMEDA_BOOT__;
setLocale(boot?.locale ?? navigator.language);
document.documentElement.dataset.theme = boot?.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
if (boot?.colors) {
  const root = document.documentElement;
  root.dataset.mobileColors = 'true';
  for (const [key, value] of Object.entries(boot.colors)) {
    if (typeof value !== 'string') continue;
    const cssKey = key.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`);
    root.style.setProperty(`--mobile-${cssKey}`, value);
  }
}
const host = createHost();
const store = new LibraryClient(host, listener => {
  const receive = (event: Event) => listener((event as CustomEvent<WorkbenchSnapshot>).detail);
  window.addEventListener('umeda-library-state', receive);
  return () => window.removeEventListener('umeda-library-state', receive);
});
const root = createRoot(document.getElementById('root')!);
root.render(<KnowledgeApp store={store} />);
window.addEventListener('beforeunload', () => { root.unmount(); store.dispose(); });

window.umedaWorkbenchClose = async () => {
  try { await flushBeforeLeave(); await host.call('navigateHome'); }
  catch { window.dispatchEvent(new Event('umeda-save-error')); }
};
