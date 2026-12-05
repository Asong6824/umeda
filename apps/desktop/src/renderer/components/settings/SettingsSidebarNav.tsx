import type { SettingsSearchContext } from './settingsSearchTypes';
import { useState, type ComponentType, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { LucideProps } from 'lucide-react';
import {
  Boxes,
  ChartColumn,
  CircleDollarSign,
  CircleHelp,
  Database,
  FileUp,
  Info,
  Keyboard,
  MessageCircle,
  Mic,
  MonitorCog,
  MonitorSmartphone,
  Palette,
  Plug,
  Settings2,
  Sparkles,
  Wrench,
  Users,
} from 'lucide-react';

import { cn } from '@/lib/utils';
import { TAB_LABEL_KEY, type SettingsTab, type VisibleSettingsTab } from '@/lib/tabLabels';
import { SettingsSearchBox } from './SettingsSearchBox';

const NAV_ITEM_CLASS =
  'flex h-9 w-full items-center gap-2.5 rounded-full px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]';
const NAV_ITEM_IDLE_CLASS =
  'border border-transparent text-[var(--settings-menu-text)] hover:bg-sidebar-item-hover';
const NAV_ITEM_ACTIVE_CLASS =
  'border border-[var(--sidebar-item-active-border)] bg-sidebar-item-active font-medium text-[var(--sidebar-item-active-foreground)]';

/** Screen + top capsule: the Dynamic Island silhouette, not a generic window. */
function AgentIslandNavIcon({
  size = 15,
  strokeWidth = 1.8,
  className,
  ...props
}: LucideProps): ReactElement {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      {...props}
    >
      <rect x="4.5" y="4.5" width="15" height="15" rx="3.75" />
      <rect x="7" y="6.25" width="10" height="3.6" rx="1.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

type SettingsNavIcon = ComponentType<LucideProps>;

const TAB_ICON: Record<VisibleSettingsTab, SettingsNavIcon> = {
  general: Settings2,
  appearance: Palette,
  billing: CircleDollarSign,
  usage: ChartColumn,
  personalization: Sparkles,
  providers: Boxes,
  'voice-input': Mic,
  shortcuts: Keyboard,
  'agent-island': AgentIslandNavIcon,
  import: FileUp,
  'remote-control': MonitorSmartphone,
  'shared-tasks': Users,
  ghosts: Plug,
  'builtin-tools': Wrench,
  'computer-use': MonitorCog,
  'im-bot': MessageCircle,
  help: CircleHelp,
  about: Info,
  storage: Database,
};

/** Group existing categories without removing routes or account/platform filtering. */
const NAV_GROUPS = [
  {
    key: 'preferences',
    tabs: [
      'general',
      'appearance',
      'personalization',
      'voice-input',
      'im-bot',
      'shortcuts',
      'agent-island',
    ],
  },
  { key: 'models', tabs: ['providers', 'billing', 'usage'] },
  { key: 'tools', tabs: ['ghosts', 'builtin-tools', 'computer-use'] },
  { key: 'connections', tabs: ['remote-control', 'shared-tasks'] },
  { key: 'data', tabs: ['import', 'storage', 'help', 'about'] },
] as const satisfies ReadonlyArray<{ key: string; tabs: readonly VisibleSettingsTab[] }>;

interface SettingsSidebarNavProps {
  tabIds: readonly VisibleSettingsTab[];
  searchContext?: SettingsSearchContext;
  activeTab: SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  onSelectSearchResult?: (result: { tab: SettingsTab; sectionId: string }) => void;
}

/** Settings left nav. Every item is an in-panel tab with a matching lucide mark. */
export function SettingsSidebarNav({
  tabIds,
  searchContext,
  activeTab,
  onSelectTab,
  onSelectSearchResult,
}: SettingsSidebarNavProps) {
  const { t } = useTranslation();
  const orderedTabs = NAV_GROUPS.flatMap((group) =>
    group.tabs.filter((tab) => tabIds.includes(tab)),
  );
  // Manual activation: arrows move focus, Enter/Space select. Avoid loading heavy
  // pages merely while a keyboard user scans the navigation.
  const [focusState, setFocusState] = useState({ activeTab, tab: activeTab });
  const focusedTab =
    focusState.activeTab === activeTab && orderedTabs.includes(focusState.tab as VisibleSettingsTab)
      ? focusState.tab
      : (orderedTabs.find((tab) => tab === activeTab) ?? orderedTabs[0]);

  const footerTabs = orderedTabs.filter((tab) => tab === 'help' || tab === 'about');
  const renderTab = (tabId: VisibleSettingsTab) => {
    const selected = activeTab === tabId;
    const Icon = TAB_ICON[tabId];
    return (
      <button
        key={tabId}
        id={`settings-tab-${tabId}`}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-controls={`settings-panel-${tabId}`}
        tabIndex={focusedTab === tabId ? 0 : -1}
        onFocus={() => setFocusState({ activeTab, tab: tabId })}
        onKeyDown={(event) => {
          if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          const index = orderedTabs.indexOf(tabId);
          const next =
            event.key === 'ArrowDown'
              ? (index + 1) % orderedTabs.length
              : event.key === 'ArrowUp'
                ? (index - 1 + orderedTabs.length) % orderedTabs.length
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? orderedTabs.length - 1
                    : null;
          if (next === null) return;
          event.preventDefault();
          document.getElementById(`settings-tab-${orderedTabs[next]}`)?.focus();
        }}
        onClick={() => onSelectTab(tabId)}
        className={cn(NAV_ITEM_CLASS, selected ? NAV_ITEM_ACTIVE_CLASS : NAV_ITEM_IDLE_CLASS)}
      >
        <Icon
          size={15}
          strokeWidth={1.8}
          aria-hidden="true"
          className={cn(
            'shrink-0',
            selected ? 'text-sidebar-item-active-foreground' : 'text-[var(--settings-menu-text)]',
          )}
        />
        <span className="leading-none">{t(TAB_LABEL_KEY[tabId])}</span>
      </button>
    );
  };

  return (
    <>
      <SettingsSearchBox
        visibleTabIds={tabIds}
        searchContext={searchContext}
        onSelect={onSelectSearchResult}
      />
      <nav
        role="tablist"
        aria-orientation="vertical"
        aria-label={t('settings.title')}
        className="flex min-h-0 flex-1 flex-col gap-4"
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 py-1">
          {NAV_GROUPS.map((group) => {
            const tabs = group.tabs.filter(
              (tab) => tabIds.includes(tab) && tab !== 'help' && tab !== 'about',
            );
            if (!tabs.length) return null;
            return (
              <div
                key={group.key}
                role="group"
                aria-label={t(`settings.navGroups.${group.key}`)}
                className="flex flex-col gap-0.5"
              >
                <div
                  aria-hidden="true"
                  className="mb-1 px-3 text-12 font-medium text-[var(--text-secondary-mid)]"
                >
                  {t(`settings.navGroups.${group.key}`)}
                </div>
                {tabs.map(renderTab)}
              </div>
            );
          })}
        </div>
        {footerTabs.length > 0 && (
          <div
            role="group"
            aria-label={t('settings.navGroups.data')}
            className="flex shrink-0 flex-col gap-0.5 px-1 pb-4"
          >
            {footerTabs.map(renderTab)}
          </div>
        )}
      </nav>
    </>
  );
}
