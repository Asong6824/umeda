import { BookOpen, LibraryBig } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SidebarIconButton } from '@/components/sidebar/SidebarIconButton';
import { cn } from '@/lib/utils';
import { preloadBookshelfRoute, preloadKosRoute, useKosAvailable } from './client';

export function KosNavEntry({ compact = false, bookshelf = false }: { compact?: boolean; bookshelf?: boolean }) {
  const available = useKosAvailable(), navigate = useNavigate(), location = useLocation(), { t } = useTranslation();
  if (!available) return null;
  const path = bookshelf ? '/bookshelf' : '/kos', label = t(bookshelf ? 'umedaKos.bookshelf' : 'umedaKos.title'), NavIcon = bookshelf ? BookOpen : LibraryBig;
  const preload = bookshelf ? preloadBookshelfRoute : preloadKosRoute;
  const active = location.pathname === path;
  if (compact) return <div className="flex justify-center" onMouseEnter={preload} onFocus={preload}><SidebarIconButton icon={NavIcon} label={label} active={active} onClick={() => navigate(path)} /></div>;
  return <div className="px-3 pb-1"><button type="button" onMouseEnter={preload} onFocus={preload} onClick={() => navigate(path)} aria-current={active ? 'page' : undefined}
    className={cn('flex h-8 w-full items-center gap-2.5 rounded-full px-3 text-sm text-[var(--sidebar-nav-text)] hover:bg-sidebar-item-hover', active && 'bg-sidebar-item-active font-medium text-sidebar-item-active-foreground hover:bg-sidebar-item-active')}>
    <NavIcon size={15} strokeWidth={1.8} aria-hidden="true" /><span>{label}</span>
  </button></div>;
}
