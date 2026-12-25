import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { parseDashboardWorkActivityRead, parseDashboardWorkRead, parseDashboardWorkPage } from '@umeda/kos-workbench/dashboard';
import { dashboardWorkSource, dashboardOpenId } from '@umeda/kos-workbench/dashboard/work';
import { requestWork, sameWorkOwner, useWorkOwner } from '../work-management/client';
import type { WorkOwnerStamp } from '@umeda/maker-shared/work-management';
import { LibraryClient } from '@umeda/kos-workbench/library/client';
import type { WorkbenchSnapshot } from '@umeda/kos-workbench/library/model';
import type { WorkbenchHost } from '@umeda/kos-workbench/library/ports';
import { flushBeforeLeave } from '@umeda/kos-workbench/host';
import { setLocale } from '@umeda/kos-workbench/messages';
import { scopeWorkbenchCss } from '@umeda/kos-workbench/ui/scopeCss';
import workbenchCss from '@umeda/kos-workbench/theme.css?raw';
import dashboardCss from '@umeda/kos-workbench/dashboard.css?raw';
import bookshelfCss from '@umeda/kos-workbench/bookshelf.css?raw';
import { Spinner } from '@/components/ui/spinner';
import i18n from '@/i18n';
import { useKosAvailable } from './client';
import { submitKosCardAi } from './cardAi';
import { useKosTheme } from './theme';

// Code-split the three Umeda KOS apps so /workbench, /kos, and /bookshelf never pull
// each other's UI trees (whiteboard / d3-force / CodeMirror) on initial open.
const KnowledgeApp = lazy(() =>
  import('@umeda/kos-workbench/ui/KnowledgeApp').then(m => ({ default: m.KnowledgeApp })),
);
const DashboardApp = lazy(() =>
  import('@umeda/kos-workbench/ui/DashboardApp').then(m => ({ default: m.DashboardApp })),
);
const BookshelfApp = lazy(() =>
  import('@umeda/kos-workbench/ui/BookshelfApp').then(m => ({ default: m.BookshelfApp })),
);

function KosPaneFallback() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <Spinner />
    </div>
  );
}

type ElectronApiRoot = NonNullable<Window['electronAPI']>;
interface SharedLibraryHandle {
  ownerKey: string;
  store: LibraryClient;
  setHost(host: WorkbenchHost): void;
}
const sharedLibraryCache = new WeakMap<ElectronApiRoot, SharedLibraryHandle>();

function acquireSharedLibraryClient(
  root: ElectronApiRoot,
  ownerKey: string,
  host: WorkbenchHost,
): LibraryClient {
  const existing = sharedLibraryCache.get(root);
  if (existing && existing.ownerKey === ownerKey) {
    existing.setHost(host);
    return existing.store;
  }
  if (existing) {
    existing.store.dispose();
  }
  let activeHost = host;
  const delegatingHost: WorkbenchHost = {
    call: (operation, payload) => activeHost.call(operation, payload),
  };
  const store = new LibraryClient(delegatingHost, listener =>
    root.kosLibrary.onState(snapshot => listener(snapshot as WorkbenchSnapshot)));
  sharedLibraryCache.set(root, {
    ownerKey,
    store,
    setHost(nextHost) { activeHost = nextHost; },
  });
  return store;
}

const SCOPE = '.kos-native';
let styleInstalled = false;
function installStyle() {
  if (styleInstalled) return;
  styleInstalled = true;
  const existing = document.head.querySelector<HTMLStyleElement>('style[data-kos-native="true"]');
  const style = existing ?? document.createElement('style');
  style.dataset.kosNative = 'true';
  style.textContent = `${scopeWorkbenchCss(workbenchCss, SCOPE)}\n${scopeWorkbenchCss(dashboardCss, SCOPE)}\n${scopeWorkbenchCss(bookshelfCss, SCOPE)}\n${SCOPE} .knowledge-shell { height: 100%; }`;
  if (!existing) document.head.append(style);
  // Heavy readers are bundled by the host and fetched only on first open.
  window.UmedaReadersLoader = () => import('./readers');
}

function createHost(navigateHome: () => void, openNewTask: () => void, owner: WorkOwnerStamp, openWork: (id?: string) => void): WorkbenchHost {
  return {
    async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'workRead') {
        const input = parseDashboardWorkRead(payload);
        return parseDashboardWorkPage(await requestWork({ operation: 'list', ...input, limit: 50 }, owner)) as T;
      }
      if (operation === 'workByKnowledge') {
        const query = (payload ?? {}) as { vaultId?: unknown; documentId?: unknown; path?: unknown };
        if (typeof query.vaultId !== 'string' || !query.vaultId || (typeof query.documentId !== 'string' && typeof query.path !== 'string')) {
          throw new Error('INVALID_WORK_LINK_QUERY');
        }
        const reply = await requestWork({
          operation: 'list',
          knowledge_vault_id: query.vaultId,
          ...(typeof query.documentId === 'string' && query.documentId ? { knowledge_document_id: query.documentId } : {}),
          ...(typeof query.path === 'string' && query.path ? { knowledge_path: query.path } : {}),
          limit: 20,
        }, owner);
        return { items: (reply.items ?? []).map(({ id, kind, title, status }) => ({ id, kind, title, status })) } as T;
      }
      if (operation === 'workActivity') {
        const input = parseDashboardWorkActivityRead(payload);
        // The shared dashboard source validates and unwraps the response.
        return await requestWork({ operation: 'activity', ...input }, owner) as T;
      }
      if (operation === 'workStatus') {
        const value = await window.electronAPI.workManagement.syncStatus?.(owner);
        if (!value) throw new Error('WORK_STATUS_UNAVAILABLE');
        return { queued: value.queued, conflict_count: value.conflict_count, last_contact: value.last_contact, error: !!value.error } as T;
      }
      if (operation === 'workOpen') { openWork(dashboardOpenId(payload)); return undefined as T; }
      if (operation === 'library') {
        const reply = await window.electronAPI.kosLibrary.call(payload);
        if (!reply.ok) throw Object.assign(new Error(reply.error), reply.status ? { status: reply.status } : {});
        return reply.result as T;
      }
      if (operation === 'bookResource') {
        return await window.electronAPI.kosLibrary.bookResource?.(payload) as T;
      }
      if (operation === 'openExternal') {
        const url = new URL((payload as { url: string }).url);
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password
          || !(await window.electronAPI.openExternal(url.href)).success) throw new Error('无法打开此链接。');
        return undefined as T;
      }
      if (operation === 'zlibrary') {
        const reply = await window.electronAPI.zlibrary.call(payload);
        if (!reply.ok) {
          // 界面要按错误码分流（连不上／登录失效／额度用完），不能只看提示文字。
          const failure = new Error(reply.hint) as Error & { code?: string };
          failure.code = reply.error;
          throw failure;
        }
        return reply.result as T;
      }
      if (operation === 'cardAi') return submitKosCardAi(payload, openNewTask) as T;
      if (operation === 'navigateHome') { navigateHome(); return undefined as T; }
      throw new Error('UNSUPPORTED_KOS_OPERATION');
    },
  };
}

function KosWorkspace({ dashboard = false, bookshelf = false }: { dashboard?: boolean; bookshelf?: boolean }) {
  const navigate = useNavigate();
  const theme = useKosTheme();
  const owner = useWorkOwner();
  const ownerKey = `${owner.dataOwnerId ?? ''}:${owner.ownerGeneration ?? 0}`;
  const root = window.electronAPI;
  const host = useMemo(() => createHost(() => navigate('/'), () => navigate('/cc-agent/new'), owner, id => navigate(id ? `/work?item=${encodeURIComponent(id)}` : '/work')), [owner.dataOwnerId, owner.ownerGeneration]);
  const work = useMemo(() => dashboardWorkSource(host, listener => window.electronAPI.workManagement.onChanged(stamp => { if (sameWorkOwner(owner, stamp)) listener(); })), [host]);
  const store = useMemo(() => {
    window.__UMEDA_BOOT__ = { platform: 'desktop', theme: 'light', locale: i18n.language, hostLibrary: true };
    return acquireSharedLibraryClient(root, ownerKey, host);
  }, [root, ownerKey, host]);
  useEffect(() => () => { void flushBeforeLeave(); }, [store]);
  return <div className="kos-native flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden" data-theme={theme} data-desktop-host="true">
    <Suspense fallback={<KosPaneFallback />}>
      {dashboard ? <DashboardApp store={store} work={work} locale={i18n.language} /> : bookshelf ? <BookshelfApp store={store} /> : <KnowledgeApp store={store} />}
    </Suspense>
  </div>;
}

export function KosPage({ dashboard = false, bookshelf = false }: { dashboard?: boolean; bookshelf?: boolean }) {
  const available = useKosAvailable(), { t } = useTranslation();
  const [, rerender] = useState(0);
  const owner = useWorkOwner();
  installStyle();
  setLocale(i18n.language);
  useEffect(() => {
    const changed = () => { setLocale(i18n.language); rerender(value => value + 1); };
    i18n.on('languageChanged', changed);
    return () => { i18n.off('languageChanged', changed); };
  }, []);
  if (available === null) return null;
  if (!available) return <section className="flex h-full items-center justify-center p-8 text-sm text-[var(--text-secondary)]">{t('umedaKos.unavailable')}</section>;
  return <KosWorkspace key={`${owner.dataOwnerId}:${owner.ownerGeneration}:${dashboard}:${bookshelf}`} dashboard={dashboard} bookshelf={bookshelf} />;
}
export function WorkbenchPage() { return <KosPage dashboard />; }
export function BookshelfPage() { return <KosPage bookshelf />; }
