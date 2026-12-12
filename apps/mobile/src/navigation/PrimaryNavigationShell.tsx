import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { usePathname, useRouter } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { UMEDA_STANDALONE } from '@/config/standalone';
import { useAuth } from '@/auth/AuthContext';
import { GeometryContext, PaneViewportProvider, useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import { HomeChromeDrawer } from '@/session/HomeChromeDrawer';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { Text } from '@/components/AppText';
import { fontWeight, iconSize, iconStroke, lineHeight, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { PrimaryNavigationContext, type NavigationLeaveGuard } from './PrimaryNavigationContext';
import { PrimaryNavigationMenu, type PrimaryPath } from './PrimaryNavigationMenu';
import { primaryNavigationLayout } from './primaryNavigationLayout';

/** One window-level presentation. Resizing never re-keys routes or their services. */
export function PrimaryNavigationShell({ children }: { children: ReactNode }) {
  const window = useAdaptiveWindow(), path = usePathname(), router = useRouter(), auth = useAuth();
  const { t } = useTranslation(), { colors } = useTheme(), styles = useThemedStyles(makeStyles);
  const [collapsed, setCollapsed] = useState(false), [drawerOpen, setDrawerOpen] = useState(false);
  const enabled = UMEDA_STANDALONE && auth.initialized && auth.isLocalMode
    && !['/login', '/add-account', '/devices/desktop/', '/remote-desktop'].some(prefix => path.startsWith(prefix));
  const layout = useMemo(() => primaryNavigationLayout(window, collapsed, enabled), [window, collapsed, enabled]);
  const leaveGuard = useRef<NavigationLeaveGuard | null>(null);
  const drawerPresent = useRef(false);
  const searchAfterDrawer = useRef(false);
  const registerLeaveGuard = useCallback((guard: NavigationLeaveGuard) => {
    leaveGuard.current = guard;
    return () => { if (leaveGuard.current === guard) leaveGuard.current = null; };
  }, []);
  useEffect(() => { setDrawerOpen(false); }, [layout.persistent]);
  const openMenu = useCallback(() => {
    if (layout.persistent) setCollapsed(value => !value);
    else { drawerPresent.current = true; setDrawerOpen(true); }
  }, [layout.persistent]);
  const context = useMemo(() => enabled ? { openMenu, persistent: layout.persistent, registerLeaveGuard } : null, [enabled, openMenu, layout.persistent, registerLeaveGuard]);
  const navigate = useCallback((target: PrimaryPath) => {
    if (path === target) return;
    // Top-level destinations replace one another, rather than piling up a stack.
    const leave = () => { searchAfterDrawer.current = false; setDrawerOpen(false); router.replace(target); };
    if (leaveGuard.current) leaveGuard.current(leave); else leave();
  }, [path, router]);
  const showTaskSearch = useCallback(() => {
    const params = { taskSearch: randomUUID() };
    if (path === '/devices') router.setParams(params);
    else router.replace({ pathname: '/devices', params });
  }, [path, router]);
  const finishDrawerClose = useCallback(() => {
    drawerPresent.current = false;
    if (!searchAfterDrawer.current) return;
    searchAfterDrawer.current = false;
    if (enabled) showTaskSearch();
  }, [enabled, showTaskSearch]);
  useEffect(() => {
    // Resizing can unmount the overlay before its close callback runs.
    if (layout.persistent || !enabled) finishDrawerClose();
  }, [layout.persistent, enabled, finishDrawerClose]);
  const openSearch = useCallback(() => {
    const leave = () => {
      if (drawerPresent.current) { searchAfterDrawer.current = true; setDrawerOpen(false); }
      else showTaskSearch();
    };
    if (path !== '/devices' && leaveGuard.current) leaveGuard.current(leave); else leave();
  }, [path, showTaskSearch]);
  const menu = <PrimaryNavigationMenu path={path} navigate={navigate} onOpenSearch={openSearch} />;
  return <PrimaryNavigationContext.Provider value={context}>
    <View style={styles.root}>
      <View pointerEvents={layout.persistent ? 'auto' : 'none'} accessibilityElementsHidden={!layout.persistent}
        importantForAccessibility={layout.persistent ? 'auto' : 'no-hide-descendants'}
        style={[styles.sidebar, { width: layout.width, paddingLeft: layout.persistent ? window.insets.left : 0, borderRightWidth: layout.persistent ? StyleSheet.hairlineWidth : 0 }]}>
        {layout.persistent ? <>
          <View style={[styles.header, { paddingTop: window.insets.top + spacing.sm }]}>
            {!collapsed ? <Text numberOfLines={1} style={styles.title}>Umeda</Text> : null}
            <HomeHeaderGlassButton accessibilityLabel={t(collapsed ? 'umedaWork.navigation.expand' : 'umedaWork.navigation.collapse')}
              onPress={openMenu} testID="primaryNavigation.toggle">
              {collapsed ? <PanelLeftOpen size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />
                : <PanelLeftClose size={iconSize.action} strokeWidth={iconStroke.regular} color={colors.textPrimary} />}
            </HomeHeaderGlassButton>
          </View>
          {!collapsed ? <ScrollView contentContainerStyle={[styles.menu, { paddingBottom: window.insets.bottom + spacing.lg }]}>{menu}</ScrollView> : null}
        </> : null}
      </View>
      <View style={styles.content}>
        <GeometryContext.Provider value={layout.content}>
          <SafeAreaInsetsContext.Provider value={layout.content.insets}>
            <PaneViewportProvider value={{ width: layout.content.width, height: layout.content.height, x: layout.width }}>{children}</PaneViewportProvider>
          </SafeAreaInsetsContext.Provider>
        </GeometryContext.Provider>
      </View>
    </View>
    {enabled && !layout.persistent ? <HomeChromeDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onClosed={finishDrawerClose}
      user={auth.user} accountActionsAvailable={false} navigationContent={menu}
      onOpenSearch={openSearch} onOpenAccounts={() => {}} onOpenDevices={() => navigate('/devices/manage')}
      onOpenSettings={() => navigate('/settings')} onLogout={() => {}} /> : null}
  </PrimaryNavigationContext.Provider>;
}
const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: colors.surface },
  sidebar: { overflow: 'hidden', backgroundColor: colors.surface, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xs, paddingBottom: spacing.lg },
  title: { flex: 1, marginLeft: spacing.md, fontSize: typeScale.title, lineHeight: lineHeight.title, fontWeight: fontWeight.semibold, color: colors.textPrimary },
  menu: { paddingHorizontal: spacing.sm },
  content: { flex: 1, minWidth: 0 },
});
