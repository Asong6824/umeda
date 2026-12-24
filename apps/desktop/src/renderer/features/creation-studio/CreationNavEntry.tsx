import { Feather } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import { cn } from '@/lib/utils';
import { useCreationAvailable } from './client';

let preloaded = false;
function preloadCreationRoute(): void {
  if (preloaded) return;
  preloaded = true;
  void import('./CreationPage').catch(() => {
    preloaded = false;
  });
}

export function CreationNavEntry({ compact = false }: { compact?: boolean }) {
  const available = useCreationAvailable();
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation();

  if (!available) return null;

  const active = location.pathname === '/creation';
  const label = t('umedaCreation.title');

  if (compact) {
    return (
      <div className="flex justify-center" onMouseEnter={preloadCreationRoute} onFocus={preloadCreationRoute}>
        <SidebarIconButton
          icon={Feather}
          label={label}
          active={active}
          onClick={() => navigate('/creation')}
        />
      </div>
    );
  }

  return (
    <div className="px-3 pb-1">
      <button
        type="button"
        onMouseEnter={preloadCreationRoute}
        onFocus={preloadCreationRoute}
        onClick={() => navigate('/creation')}
        aria-current={active ? 'page' : undefined}
        className={cn(
          'flex h-8 w-full items-center gap-2.5 rounded-full px-3 text-sm text-[var(--sidebar-nav-text)] hover:bg-sidebar-item-hover',
          active && 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground hover:bg-sidebar-item-active',
        )}
      >
        <Feather size={15} strokeWidth={1.8} aria-hidden="true" />
        <span>{label}</span>
      </button>
    </div>
  );
}
