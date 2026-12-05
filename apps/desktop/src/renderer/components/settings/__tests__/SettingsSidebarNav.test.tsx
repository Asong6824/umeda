/**
 * Unit: production nav/input keyboard behavior (DESIGN §14.2, APG tabs).
 * Existing coverage only clicked tabs. Minimal failure: two visible tabs and
 * ArrowDown/Home/End; focus must move without selecting a heavy page.
 * Single-file runtime is recorded in the delivery notes.
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TAB_IDS, type VisibleSettingsTab } from '@/lib/tabLabels';
import { SettingsSidebarNav } from '../SettingsSidebarNav';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        'settings.title': 'Settings',
        'settings.tabs.ghosts': 'Plugins',
        'settings.tabs.general': 'General',
        'settings.tabs.builtinTools': 'Tools',
      })[key] ?? key,
  }),
}));

describe('SettingsSidebarNav', () => {
  it('selects Plugins as an in-panel settings tab', () => {
    const onSelectTab = vi.fn();

    render(<SettingsSidebarNav tabIds={TAB_IDS} activeTab="general" onSelectTab={onSelectTab} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Plugins' }));

    expect(onSelectTab).toHaveBeenCalledWith('ghosts');
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Plugins' }).getAttribute('aria-selected')).toBe(
      'false',
    );
  });

  it('renders a leading icon for every settings tab', () => {
    render(<SettingsSidebarNav tabIds={TAB_IDS} activeTab="general" onSelectTab={vi.fn()} />);

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(TAB_IDS.length);
    for (const tab of tabs) {
      expect(tab.querySelector('svg')).not.toBeNull();
    }
  });

  it('uses one tab stop and moves focus without selecting a page', () => {
    const onSelectTab = vi.fn();
    render(
      <SettingsSidebarNav
        tabIds={['general', 'ghosts']}
        activeTab="general"
        onSelectTab={onSelectTab}
      />,
    );
    const general = screen.getByRole('tab', { name: 'General' });
    const plugins = screen.getByRole('tab', { name: 'Plugins' });
    expect(screen.getByRole('tablist').getAttribute('aria-orientation')).toBe('vertical');
    expect([general.tabIndex, plugins.tabIndex]).toEqual([0, -1]);
    fireEvent.focus(general);
    fireEvent.keyDown(general, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(plugins);
    expect([general.tabIndex, plugins.tabIndex]).toEqual([-1, 0]);
    expect(onSelectTab).not.toHaveBeenCalled();
    fireEvent.keyDown(plugins, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(general);
    fireEvent.keyDown(general, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(plugins);
    fireEvent.keyDown(plugins, { key: 'Home' });
    expect(document.activeElement).toBe(general);
    fireEvent.keyDown(general, { key: 'End' });
    expect(document.activeElement).toBe(plugins);
    fireEvent.click(plugins);
    expect(onSelectTab).toHaveBeenCalledWith('ghosts');
  });

  it('keeps external selections and removed categories reachable', () => {
    const tabIds: VisibleSettingsTab[] = ['general', 'ghosts'];
    const { rerender } = render(
      <SettingsSidebarNav tabIds={tabIds} activeTab="general" onSelectTab={vi.fn()} />,
    );
    rerender(<SettingsSidebarNav tabIds={tabIds} activeTab="ghosts" onSelectTab={vi.fn()} />);
    expect(screen.getByRole('tab', { name: 'Plugins' }).tabIndex).toBe(0);
    rerender(<SettingsSidebarNav tabIds={['general']} activeTab="ghosts" onSelectTab={vi.fn()} />);
    expect(screen.getByRole('tab', { name: 'General' }).tabIndex).toBe(0);
  });

  it('retains a visible search label when entering a query', () => {
    render(<SettingsSidebarNav tabIds={['general']} activeTab="general" onSelectTab={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'settings.search.ariaLabel' });
    const label = screen.getByText('settings.search.ariaLabel', { selector: 'label' });
    expect(label.getAttribute('for')).toBe(input.id);
    expect(input.getAttribute('placeholder')).toBeNull();
    fireEvent.change(input, { target: { value: 'General' } });
    expect(label.isConnected).toBe(true);
  });
});
