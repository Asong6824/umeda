import { createRoot } from 'react-dom/client';
import { KnowledgeApp } from './ui/KnowledgeApp';
import { DashboardApp } from './ui/DashboardApp';
import { BookshelfApp } from './ui/BookshelfApp';
import { dashboardWorkSource } from './dashboard/work';
import { createHost, flushBeforeLeave } from './host';
import { LibraryClient } from './library/client';
import type { WorkbenchSnapshot } from './library/service';
import { setLocale } from './messages';

// Embedded Mobile and QA entry; Desktop imports KnowledgeApp directly.
const boot = window.__UMEDA_BOOT__;
// Host identity survives iPad window resizing and switching between touch/trackpad.
document.documentElement.dataset.platform = boot?.platform ?? 'desktop';
if (boot?.mobileLayoutTier) document.documentElement.dataset.mobileLayout = boot.mobileLayoutTier;
if (boot?.mobileLayout) document.documentElement.dataset.mobileSizeClass = boot.mobileLayout;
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
const work = dashboardWorkSource(host, listener => {
  window.addEventListener('umeda-work-change', listener);
  return () => window.removeEventListener('umeda-work-change', listener);
});
const render = (locale = boot?.locale ?? navigator.language) => root.render(boot?.screen === 'dashboard' ? <DashboardApp store={store} work={work} locale={locale} /> : boot?.screen === 'bookshelf' ? <BookshelfApp store={store} /> : <KnowledgeApp store={store} initialView={boot?.initialInbox ? 'inbox' : boot?.platform === 'mobile' ? 'cardLibrary' : 'whiteboards'} />);
render();
window.addEventListener('umeda-locale-change', event => {
  const locale = (event as CustomEvent<unknown>).detail;
  if (typeof locale === 'string' && locale.length <= 64) { setLocale(locale); render(locale); }
});
window.addEventListener('beforeunload', () => { root.unmount(); store.dispose(); });

window.umedaWorkbenchClose = async () => {
  try { await flushBeforeLeave(); await host.call('navigateHome'); }
  catch { window.dispatchEvent(new Event('umeda-save-error')); }
};
