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
import { UmedaOtterMark } from '@/components/UmedaOtterMark';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { PrimaryNavigationContext, type NavigationLeaveGuard } from './PrimaryNavigationContext';
import { PrimaryNavigationMenu, primaryNavigationEntries, type PrimaryPath } from './PrimaryNavigationMenu';
import { primaryNavigationLayout } from './primaryNavigationLayout';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';

const PRIMARY_ROOT_PATHS = new Set<string>(
  primaryNavigationEntries
    .filter((entry): entry is Extract<(typeof primaryNavigationEntries)[number], { path: string }> => 'path' in entry)
    .map(entry => entry.path),
);

/** One window-level presentation. Resizing never re-keys routes or their services. */
export function PrimaryNavigationShell({ children }: { children: ReactNode }) {
  const window = useAdaptiveWindow(), path = usePathname(), router = useRouter(), auth = useAuth();
  const { t } = useTranslation(), { colors } = useTheme(), styles = useThemedStyles(makeStyles);
  const [collapsed, setCollapsed] = useState(false), [drawerOpen, setDrawerOpen] = useState(false);
  const [innerSwipeBackClaims, setInnerSwipeBackClaims] = useState(0);
  const enabled = UMEDA_STANDALONE && auth.initialized && auth.isLocalMode
    && !['/devices/desktop/', '/remote-desktop'].some(prefix => path.startsWith(prefix));
  const layout = useMemo(() => primaryNavigationLayout(window, collapsed, enabled), [window, collapsed, enabled]);
  const leaveGuard = useRef<NavigationLeaveGuard | null>(null);
  const drawerPresent = useRef(false);
  const searchAfterDrawer = useRef(false);
  const registerLeaveGuard = useCallback((guard: NavigationLeaveGuard) => {
    leaveGuard.current = guard;
    return () => { if (leaveGuard.current === guard) leaveGuard.current = null; };
  }, []);
  const registerSwipeBackClaim = useCallback(() => {
    setInnerSwipeBackClaims(count => count + 1);
    return () => { setInnerSwipeBackClaims(count => Math.max(0, count - 1)); };
  }, []);
  useEffect(() => { setDrawerOpen(false); }, [layout.persistent]);
  const openMenu = useCallback(() => {
    if (layout.persistent) setCollapsed(value => !value);
    else { drawerPresent.current = true; setDrawerOpen(true); }
  }, [layout.persistent]);
  const context = useMemo(() => enabled ? { openMenu, persistent: layout.persistent, registerLeaveGuard, registerSwipeBackClaim } : null, [enabled, openMenu, layout.persistent, registerLeaveGuard, registerSwipeBackClaim]);
  const rootDrawerSwipeEnabled = Boolean(enabled) && !layout.persistent && !drawerOpen && innerSwipeBackClaims === 0 && PRIMARY_ROOT_PATHS.has(path);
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
  const drawerMenu = <PrimaryNavigationMenu path={path} navigate={navigate} onOpenSearch={openSearch} />;
  return <PrimaryNavigationContext.Provider value={context}>
    <View style={styles.root}>
      <View pointerEvents={layout.persistent ? 'auto' : 'none'} accessibilityElementsHidden={!layout.persistent}
        importantForAccessibility={layout.persistent ? 'auto' : 'no-hide-descendants'}
        style={[styles.sidebar, { width: layout.width, paddingLeft: layout.persistent ? window.insets.left : 0, borderRightWidth: layout.persistent ? StyleSheet.hairlineWidth : 0 }]}>
        {layout.persistent ? <>
          <View style={[collapsed ? styles.headerCollapsed : styles.header, { paddingTop: window.insets.top + spacing.sm }]}>
            {!collapsed ? (
              <View style={styles.brandRow}>
                <UmedaOtterMark dimension={26} testID="primaryNav.brandMark" />
                <Text numberOfLines={1} style={styles.title}>Umeda</Text>
              </View>
            ) : null}
            <HomeHeaderGlassButton accessibilityLabel={t(collapsed ? 'umedaWork.navigation.expand' : 'umedaWork.navigation.collapse')}
              onPress={openMenu} testID="primaryNavigation.toggle">
              {collapsed ? <PanelLeftOpen size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />
                : <PanelLeftClose size={iconSize.lg} strokeWidth={iconStroke.regular} color={colors.textSecondary} />}
            </HomeHeaderGlassButton>
          </View>
          {collapsed ? <View style={styles.railTopDivider} /> : null}
          <ScrollView style={styles.menuScroll} showsVerticalScrollIndicator={false}
            contentContainerStyle={collapsed ? styles.railMenu : styles.menu}>
            <PrimaryNavigationMenu path={path} navigate={navigate} onOpenSearch={openSearch} compact={collapsed} section="primary" />
          </ScrollView>
          <View style={[collapsed ? styles.railFooter : styles.footer, { paddingBottom: Math.max(window.insets.bottom, spacing.md) }]}>
            <PrimaryNavigationMenu path={path} navigate={navigate} onOpenSearch={openSearch} compact={collapsed} section="footer" />
          </View>
        </> : null}
      </View>
      <View style={styles.content}>
        <SwipeBackContainer
          enabled={rootDrawerSwipeEnabled}
          onSwipeBack={openMenu}
          edgeWidth={28}
          visualFeedback={false}
          claimInnerBack={false}
        >
          <GeometryContext.Provider value={layout.content}>
            <SafeAreaInsetsContext.Provider value={layout.content.insets}>
              <PaneViewportProvider value={{ width: layout.content.width, height: layout.content.height, x: layout.width }}>{children}</PaneViewportProvider>
            </SafeAreaInsetsContext.Provider>
          </GeometryContext.Provider>
        </SwipeBackContainer>
      </View>
    </View>
    {enabled && !layout.persistent ? <HomeChromeDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)} onClosed={finishDrawerClose}
      user={auth.user} accountActionsAvailable={false} navigationContent={drawerMenu}
      onOpenSearch={openSearch} onOpenAccounts={() => {}} onOpenDevices={() => navigate('/devices/manage')}
      onOpenSettings={() => navigate('/settings')} onLogout={() => {}} /> : null}
  </PrimaryNavigationContext.Provider>;
}
const makeStyles = (colors: ThemeColors) => StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: colors.surface },
  sidebar: { overflow: 'hidden', backgroundColor: colors.surfaceTranslucentSidebar, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  headerCollapsed: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs, paddingBottom: spacing.sm },
  railTopDivider: { alignSelf: 'center', width: 24, height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginBottom: spacing.sm },
  brandRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginLeft: spacing.xs, minWidth: 0 },
  title: { flex: 1, fontSize: typeScale.subtitle, lineHeight: lineHeight.subtitle, fontWeight: fontWeight.semibold, color: colors.textPrimary },
  menuScroll: { flex: 1 },
  menu: { paddingHorizontal: spacing.md, paddingBottom: spacing.md },
  railMenu: { alignItems: 'center', paddingHorizontal: spacing.xs, paddingBottom: spacing.md },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: spacing.sm, paddingHorizontal: spacing.md },
  railFooter: { alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: spacing.sm, paddingHorizontal: spacing.xs },
  content: { flex: 1, minWidth: 0 },
});
