import { LayoutDashboard, ListChecks } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import { cn } from '@/lib/utils';
import { preloadWorkbenchRoute } from '../kos/client';
import { useWorkAvailable } from './client';

let workPreloaded = false;
function preloadWorkRoute(): void {
  if (workPreloaded) return;
  workPreloaded = true;
  void import('./WorkPage').catch(() => {
    workPreloaded = false;
  });
}

export function WorkNavEntry({ compact = false }: { compact?: boolean }) {
  const available = useWorkAvailable(), navigate = useNavigate(), location = useLocation(), { t } = useTranslation();
  if (!available) return null;
  const active = location.pathname === '/work';
  const dashboardActive = location.pathname === '/workbench';
  if (compact) return (
    <>
      <div className="flex justify-center" onMouseEnter={preloadWorkbenchRoute} onFocus={preloadWorkbenchRoute}>
        <SidebarIconButton icon={LayoutDashboard} label={t('umedaWork.workbench')} active={dashboardActive} onClick={() => navigate('/workbench')} />
      </div>
      <div className="flex justify-center" onMouseEnter={preloadWorkRoute} onFocus={preloadWorkRoute}>
        <SidebarIconButton icon={ListChecks} label={t('umedaWork.title')} active={active} onClick={() => navigate('/work')} />
      </div>
    </>
  );
  return (
    <>
      <div className="px-3 pb-1">
        <button
          type="button"
          onMouseEnter={preloadWorkbenchRoute}
          onFocus={preloadWorkbenchRoute}
          onClick={() => navigate('/workbench')}
          aria-current={dashboardActive ? 'page' : undefined}
          className={cn('flex h-8 w-full items-center gap-2.5 rounded-full px-3 text-sm text-[var(--sidebar-nav-text)] hover:bg-sidebar-item-hover', dashboardActive && 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground hover:bg-sidebar-item-active')}
        >
          <LayoutDashboard size={15} strokeWidth={1.8} aria-hidden="true" /><span>{t('umedaWork.workbench')}</span>
        </button>
      </div>
      <div className="px-3 pb-1">
        <button
          type="button"
          onMouseEnter={preloadWorkRoute}
          onFocus={preloadWorkRoute}
          onClick={() => navigate('/work')}
          aria-current={active ? 'page' : undefined}
          className={cn('flex h-8 w-full items-center gap-2.5 rounded-full px-3 text-sm text-[var(--sidebar-nav-text)] hover:bg-sidebar-item-hover', active && 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground hover:bg-sidebar-item-active')}
        >
          <ListChecks size={15} strokeWidth={1.8} aria-hidden="true" /><span>{t('umedaWork.title')}</span>
        </button>
      </div>
    </>
  );
}
