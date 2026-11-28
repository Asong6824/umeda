import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { KnowledgeApp } from '@cindy/kos-workbench/ui/KnowledgeApp';
import { LibraryClient } from '@cindy/kos-workbench/library/client';
import type { WorkbenchSnapshot } from '@cindy/kos-workbench/library/model';
import type { WorkbenchHost } from '@cindy/kos-workbench/library/ports';
import { flushBeforeLeave } from '@cindy/kos-workbench/host';
import { setLocale } from '@cindy/kos-workbench/messages';
import { scopeWorkbenchCss } from '@cindy/kos-workbench/ui/scopeCss';
import workbenchCss from '@cindy/kos-workbench/theme.css?raw';
import flowCss from '@xyflow/react/dist/base.css?raw';
import i18n from '@/i18n';
import { useKosAvailable } from './client';
import { submitKosCardAi } from './cardAi';
import { useKosTheme } from './theme';

const SCOPE = '.kos-native';
let styleInstalled = false;
function installStyle() {
  if (styleInstalled) return;
  styleInstalled = true;
  const style = document.createElement('style');
  style.dataset.kosNative = 'true';
  style.textContent = `${flowCss}\n${scopeWorkbenchCss(workbenchCss, SCOPE)}\n${SCOPE} .knowledge-shell { height: 100%; }`;
  document.head.append(style);
  // Heavy readers are bundled by the host and fetched only on first open.
  window.UmedaReadersLoader = () => import('./readers');
}

function createHost(navigateHome: () => void, openNewTask: () => void): WorkbenchHost {
  return {
    async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'library') {
        const reply = await window.electronAPI.kosLibrary.call(payload);
        if (!reply.ok) throw Object.assign(new Error(reply.error), reply.status ? { status: reply.status } : {});
        return reply.result as T;
      }
      if (operation === 'openExternal') {
        const url = new URL((payload as { url: string }).url);
        if (url.protocol !== 'https:' || url.username || url.password) throw new Error('无法打开此链接。');
        await window.electronAPI.openExternal(url.href);
        return undefined as T;
      }
      if (operation === 'cardAi') return submitKosCardAi(payload, openNewTask) as T;
      if (operation === 'navigateHome') { navigateHome(); return undefined as T; }
      throw new Error('UNSUPPORTED_KOS_OPERATION');
    },
  };
}

function KosWorkspace() {
  const navigate = useNavigate();
  const theme = useKosTheme();
  const store = useMemo(() => {
    window.__UMEDA_BOOT__ = { platform: 'desktop', theme: 'light', locale: i18n.language, hostLibrary: true };
    return new LibraryClient(createHost(() => navigate('/'), () => navigate('/cc-agent/new')), listener =>
      window.electronAPI.kosLibrary.onState(snapshot => listener(snapshot as WorkbenchSnapshot)));
  }, []);
  useEffect(() => () => { void flushBeforeLeave().finally(() => store.dispose()); }, [store]);
  return <div className="kos-native flex h-full min-h-0 w-full min-w-0 flex-1 overflow-hidden" data-theme={theme} data-desktop-host="true">
    <KnowledgeApp store={store} />
  </div>;
}

export function KosPage() {
  const available = useKosAvailable(), { t } = useTranslation();
  const [, rerender] = useState(0);
  installStyle();
  setLocale(i18n.language);
  useEffect(() => {
    const changed = () => { setLocale(i18n.language); rerender(value => value + 1); };
    i18n.on('languageChanged', changed);
    return () => { i18n.off('languageChanged', changed); };
  }, []);
  if (available === null) return null;
  if (!available) return <section className="flex h-full items-center justify-center p-8 text-sm text-[var(--text-secondary)]">{t('umedaKos.unavailable')}</section>;
  return <KosWorkspace />;
}
