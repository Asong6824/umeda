import { LibraryBig } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import { cn } from '@/lib/utils';
import { useKosAvailable } from './client';

export function KosNavEntry({ compact = false }: { compact?: boolean }) {
  const available = useKosAvailable(), navigate = useNavigate(), location = useLocation(), { t } = useTranslation();
  if (!available) return null;
  const active = location.pathname === '/kos';
  if (compact) return <div className="flex justify-center"><SidebarIconButton icon={LibraryBig} label={t('umedaKos.title')} active={active} onClick={() => navigate('/kos')} /></div>;
  return <div className="px-3 pb-1"><button type="button" onClick={() => navigate('/kos')} aria-current={active ? 'page' : undefined}
    className={cn('flex h-8 w-full items-center gap-2.5 rounded-full px-3 text-sm text-[var(--sidebar-nav-text)] hover:bg-sidebar-item-hover', active && 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground hover:bg-sidebar-item-active')}>
    <LibraryBig size={15} strokeWidth={1.8} aria-hidden="true" /><span>{t('umedaKos.title')}</span>
  </button></div>;
}
