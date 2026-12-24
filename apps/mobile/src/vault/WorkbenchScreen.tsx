import { workbenchReplyScript } from './bridge';
import { subscribeVaultChanges } from './events';
import { vaultStorageScope } from './scope';
import { mobileLibrary } from './runtime';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Linking, Platform, StyleSheet, View } from 'react-native';
import { ChevronLeft, Menu, RefreshCw, Search } from 'lucide-react-native';
import { useAdaptiveWindow } from '@/platform/AdaptiveWindowContext';
import WebView, { type WebViewMessageEvent } from 'react-native-webview';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { getMobileAuthOwner, isMobileAuthOwnerCurrent, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { SimpleStackHeader } from '@/platform/chrome/SimpleStackHeader';
import { HomeHeaderGlassButton } from '@/session/HomeHeaderGlassButton';
import { fontWeight, iconSize, iconStroke, lineHeight, radius, spacing, typeScale, useTheme, useThemedStyles, type ThemeColors } from '@/theme';
import { Text } from '@/components/AppText';
import { showActionMenu } from '@/platform/chrome/showActionMenu';
import { KOS_WORKBENCH_HTML } from '../../../../packages/kos-workbench/generated/mobile';
import { validCardAiRequest } from '../../../../packages/kos-workbench/src/cards/actions';
import { parseDashboardWorkActivity, parseDashboardWorkActivityRead, parseDashboardWorkRead, parseDashboardWorkPage } from '../../../../packages/kos-workbench/src/dashboard/model';
import { dashboardOpenId } from '../../../../packages/kos-workbench/src/dashboard/work';
import { mobileWork, subscribeWorkChanges } from '@/work-management/runtime';
import { usePrimaryNavigation } from '@/navigation/PrimaryNavigationContext';
import type { NavigationLeaveGuard } from '@/navigation/PrimaryNavigationContext';
import { SwipeBackContainer } from '@/components/SwipeBackContainer';

/** The embedded UI only receives a scoped HTTP and storage port, never filesystem or credentials. */
export default function WorkbenchScreen({ screen }: { screen?: 'dashboard' | 'bookshelf' }) {
  const { t, i18n } = useTranslation(), router = useRouter(), { colors, mode } = useTheme(), themed = useThemedStyles(makeThemedStyles);
  const { view } = useLocalSearchParams<{ view?: string }>();
  const initialInbox = !screen && view === 'inbox';
  const insets = useSafeAreaInsets(), adaptiveWindow = useAdaptiveWindow(), { width } = adaptiveWindow;
  const owner = useSyncExternalStore(subscribeMobileAuthOwner, getMobileAuthOwner), generation = useSelfHostedRelayRouteGeneration();
  const webview = useRef<WebView>(null), mounted = useRef(true), ready = useRef(false);
  const [bookshelfSearchActive, setBookshelfSearchActive] = useState(false);
  const [bookshelfImmersive, setBookshelfImmersive] = useState(false);
  const [bookshelfZoomed, setBookshelfZoomed] = useState(false);
  const [readerLayer, setReaderLayer] = useState<{ active: boolean; edgeOnly: boolean }>({ active: false, edgeOnly: false });
  const [subviewLayer, setSubviewLayer] = useState<{ active: boolean; edgeOnly: boolean }>({ active: false, edgeOnly: false });
  const route = getActiveSelfHostedRelay();
  const goHome = () => { if (router.canGoBack()) router.back(); else router.replace('/'); };
  const navigation = usePrimaryNavigation(), pendingLeave = useRef<(() => void) | null>(null), leaveCompleted = useRef(false);
  const requestLeave = useCallback<NavigationLeaveGuard>(leave => {
    if (leaveCompleted.current) return;
    if (route?.authMode !== 'none' || !ready.current) { leave(); return; }
    pendingLeave.current = leave;
    // Reuse KOS's flushBeforeLeave acknowledgement, including its save-error UI.
    webview.current?.injectJavaScript("if(window.umedaWorkbenchClose){void window.umedaWorkbenchClose();}else{window.ReactNativeWebView.postMessage(JSON.stringify({id:'leave',operation:'navigateHome'}));}true;");
  }, [route?.authMode]);
  useLayoutEffect(() => navigation?.registerLeaveGuard(requestLeave), [navigation, requestLeave]);
  const scope = useMemo(() => route ? vaultStorageScope(owner.accountKey, route) : '', [owner.accountKey, generation]);
  const source = useMemo(() => ({ html: KOS_WORKBENCH_HTML, baseUrl: 'https://umeda-workbench.invalid/' }), []);
  const mobileColors = useMemo(() => ({
    surface: colors.surface,
    surfaceElevated: colors.surfaceElevated,
    surfaceChip: colors.surfaceChip,
    sidebarSurface: colors.surfaceTranslucentSidebar,
    border: colors.border,
    textPrimary: colors.textPrimary,
    textSecondary: colors.textSecondary,
    textTertiary: colors.textTertiary,
    textPlaceholder: colors.textPlaceholder,
    cta: colors.cta,
    ctaText: colors.ctaText,
    statusAccent: colors.activeGlyph,
    ...(colors.statusDone ? { statusDone: colors.statusDone } : {}),
    ...(colors.destructive ? { destructive: colors.destructive } : {}),
  }), [colors, mode]);
  const mobileLayoutTier = width >= 651 ? (width >= 901 ? 'pad-wide' : 'pad-portrait') : 'phone';
  const mobileLayout: 'compact' | 'regular' = (adaptiveWindow.regularWidth ?? width >= 651) && width >= 651 ? 'regular' : 'compact';
  const themeAndLayoutScript = useMemo(() => {
    const variables = [
      ...Object.entries(mobileColors)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0)
        .map(([key, value]) => `--mobile-${key.replace(/[A-Z]/g, match => `-${match.toLowerCase()}`)}:${value}`),
      `--mobile-safe-bottom:${Math.round(insets.bottom)}px`,
    ].join(';');
    return `document.documentElement.dataset.theme=${JSON.stringify(mode)};document.documentElement.dataset.mobileColors='true';document.documentElement.dataset.mobileLayout=${JSON.stringify(mobileLayoutTier)};document.documentElement.dataset.mobileSizeClass=${JSON.stringify(mobileLayout)};document.documentElement.style.cssText=${JSON.stringify(variables)};window.dispatchEvent(new CustomEvent('umeda-layout-change',{detail:{mobileLayout:${JSON.stringify(mobileLayout)},tier:${JSON.stringify(mobileLayoutTier)}}}));true;`;
  }, [mobileColors, mode, mobileLayout, mobileLayoutTier, insets.bottom]);
  const boot = `window.__UMEDA_BOOT__=${JSON.stringify({ platform: 'mobile', theme: mode, locale: i18n.language, hostLibrary: true, colors: mobileColors, mobileLayout, mobileLayoutTier, screen, initialInbox })};true;`;
  useEffect(() => {
    mounted.current = true;
    const subscription = AppState.addEventListener('change', state => { webview.current?.injectJavaScript(state === 'active' ? "window.dispatchEvent(new Event('umeda-resume'));true;" : "window.dispatchEvent(new Event('umeda-pause'));true;"); });
    return () => { mounted.current = false; subscription.remove(); };
  }, []);
  useEffect(() => { webview.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('umeda-locale-change',{detail:${JSON.stringify(i18n.language)}}));true;`); }, [i18n.language]);
  useEffect(() => {
    webview.current?.injectJavaScript(themeAndLayoutScript);
  }, [themeAndLayoutScript]);
  const valid = () => mounted.current && isMobileAuthOwnerCurrent(owner) && getActiveSelfHostedRelay()?.baseUrl === route?.baseUrl && getActiveSelfHostedRelay()?.relayId === route?.relayId;
  useEffect(() => {
    const library = mobileLibrary();
    if (!library) return;
    return library.service.subscribe(() => {
      if (valid() && ready.current) {
        const data = JSON.stringify(library.service.getSnapshot()).replace(/</g, '\\u003c');
        webview.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('umeda-library-state',{detail:${data}}));true;`);
      }
    });
  }, [owner, scope, generation]);
  useEffect(() => subscribeVaultChanges((vaultId, revision) => {
    if (valid() && AppState.currentState === 'active') webview.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('umeda-vault-change',{detail:${JSON.stringify({ vaultId, revision })}}));true;`);
  }), [owner, scope, generation]);
  useEffect(() => screen === 'dashboard' ? subscribeWorkChanges(() => {
    if (valid() && ready.current && AppState.currentState === 'active') webview.current?.injectJavaScript("window.dispatchEvent(new Event('umeda-work-change'));true;");
  }) : undefined, [owner, scope, generation, screen]);
  const handle = async (event: WebViewMessageEvent) => {
    let id: string | undefined;
    try {
      const message = JSON.parse(event.nativeEvent.data) as { id: string; operation: string; payload?: Record<string, unknown> };
      id = message.id;
      if (!valid() || typeof id !== 'string' || id.length > 160 || !route || route.authMode !== 'none') throw new Error('unavailable');
      const payload = message.payload ?? {};
      let result: unknown;
      let taskDraft: string | undefined;
      let workTarget: { id?: string } | undefined;
      if (message.operation === 'workRead' && screen === 'dashboard') {
        const input = parseDashboardWorkRead(payload), runtime = mobileWork();
        if (!runtime) throw new Error('unavailable');
        result = parseDashboardWorkPage(await runtime.execute({ operation: 'list', ...input, limit: 50 }));
      }
      else if (message.operation === 'workActivity' && screen === 'dashboard') {
        const input = parseDashboardWorkActivityRead(payload), runtime = mobileWork();
        if (!runtime) throw new Error('unavailable');
        // Keep the response envelope while projecting out fields the WebView does not need.
        result = { activity: parseDashboardWorkActivity(await runtime.execute({ operation: 'activity', ...input })) };
      }
      else if (message.operation === 'workStatus' && screen === 'dashboard') {
        if (Object.keys(payload).length) throw new Error('invalid');
        const runtime = mobileWork(); if (!runtime) throw new Error('unavailable');
        const value = await runtime.replica({ operation: 'status' });
        result = { queued: value.queued, conflict_count: value.conflict_count, last_contact: value.last_contact, error: !!value.error };
      }
      else if (message.operation === 'workByKnowledge') {
        const query = payload as { vaultId?: unknown; documentId?: unknown; path?: unknown };
        if (typeof query.vaultId !== 'string' || !query.vaultId || (typeof query.documentId !== 'string' && typeof query.path !== 'string')) throw new Error('invalid');
        const runtime = mobileWork(); if (!runtime) throw new Error('unavailable');
        const reply = await runtime.execute({
          operation: 'list',
          knowledge_vault_id: query.vaultId,
          ...(typeof query.documentId === 'string' && query.documentId ? { knowledge_document_id: query.documentId } : {}),
          ...(typeof query.path === 'string' && query.path ? { knowledge_path: query.path } : {}),
          limit: 20,
        });
        result = { items: (reply.items ?? []).map(({ id, kind, title, status }) => ({ id, kind, title, status })) };
      }
      else if (message.operation === 'bookshelfReading' && screen === 'bookshelf') {
        const reading = Boolean(payload.reading);
        setBookshelfImmersive(reading);
        setBookshelfZoomed(reading && Boolean(payload.zoomed));
        result = { ok: true };
      }
      else if (message.operation === 'workbenchSubview') {
        const active = Boolean(payload.active);
        const edgeOnly = Boolean(payload.edgeOnly);
        if (payload.layer === 'reader') setReaderLayer({ active, edgeOnly });
        else if (payload.layer === 'subview') setSubviewLayer({ active, edgeOnly });
        result = { ok: true };
      }
      else if (message.operation === 'workOpen') workTarget = { id: dashboardOpenId(payload) };
      else if (message.operation === 'library') {
        const library = mobileLibrary();
        if (!library) throw new Error('unavailable');
        result = await library.call(payload);
      }
      else if (message.operation === 'bookResource') {
        // Mobile native Bookshelf handles books directly; WebView fallback reads via library bytes.
        result = null;
      }
      else if (message.operation === 'cardAi') {
        if (!validCardAiRequest(payload)) throw new Error('invalid');
        // The normal task composer owns device/model selection and explicit sending.
        taskDraft = payload.prompt;
        result = { disposition: 'draft' };
      }
      else if (message.operation === 'actionMenu') {
        const items = Array.isArray(payload.items) ? payload.items : [];
        if (items.length > 12 || !items.every(item => item && typeof item === 'object' && typeof (item as { key?: unknown }).key === 'string' && typeof (item as { label?: unknown }).label === 'string')) throw new Error('invalid');
        result = Platform.OS === 'ios' ? await showActionMenu({
          title: typeof payload.title === 'string' ? payload.title : undefined,
          message: typeof payload.message === 'string' ? payload.message : undefined,
          cancelLabel: typeof payload.cancelLabel === 'string' ? payload.cancelLabel : t('shared.cancel'),
          items: items.map(item => ({ key: String((item as { key: string }).key), label: String((item as { label: string }).label), disabled: Boolean((item as { disabled?: unknown }).disabled) })),
          userInterfaceStyle: mode,
        }) : { kind: 'fallback' };
      }
      else if (message.operation === 'info') result = { namespace: scope, platform: 'mobile' };
      else if (['get', 'set', 'remove'].includes(message.operation)) {
        if (typeof payload.key !== 'string' || payload.key.length > 2200) throw new Error('invalid');
        const key = `umeda.workbench.v1.${scope}.${payload.key}`;
        if (message.operation === 'get') result = await AsyncStorage.getItem(key);
        else if (message.operation === 'remove') await AsyncStorage.removeItem(key);
        else {
          if (typeof payload.value !== 'string' || payload.value.length > 4 * 1024 * 1024) throw new Error('invalid');
          await AsyncStorage.setItem(key, payload.value);
        }
      } else if (message.operation === 'http') {
        if (AppState.currentState !== 'active') throw new Error('paused');
        if (typeof payload.path !== 'string' || !/^\/api\/vaults(?:[/?]|$)/.test(payload.path) || payload.path.includes('..') || payload.path.length > 5000) throw new Error('invalid');
        const method = typeof payload.method === 'string' ? payload.method : 'GET';
        if (!['GET', 'PUT', 'DELETE'].includes(method) || (payload.body !== undefined && (typeof payload.body !== 'string' || payload.body.length > 256 * 1024))) throw new Error('invalid');
        const headers: Record<string, string> = {}, proposed = payload.headers as Record<string, unknown> | undefined;
        for (const key of ['x-vault-base-revision', 'content-type']) if (typeof proposed?.[key] === 'string') headers[key] = proposed[key];
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 90_000);
        try {
          const response = await fetch(route.baseUrl + payload.path, { method, headers, body: typeof payload.body === 'string' ? payload.body : undefined, signal: controller.signal });
          if (Number(response.headers.get('content-length')) > 4 * 1024 * 1024) throw new Error('large');
          const body = await response.text();
          if (body.length > 4 * 1024 * 1024) throw new Error('large');
          result = { status: response.status, body };
        } finally { clearTimeout(timer); }
      } else if (message.operation === 'openExternal') {
        const url = new URL(String(payload.url));
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('invalid');
        await Linking.openURL(url.href);
      } else if (message.operation === 'navigateHome') {
        if (leaveCompleted.current) return;
        leaveCompleted.current = true;
        const leave = pendingLeave.current; pendingLeave.current = null;
        if (leave) leave(); else goHome();
        return;
      }
      else throw new Error('invalid');
      if (valid()) webview.current?.injectJavaScript(workbenchReplyScript({ id, result }));
      if (taskDraft && valid()) router.push({ pathname: '/sessions/new', params: { draft: taskDraft } });
      if (workTarget && valid()) router.push({ pathname: '/work', params: workTarget.id ? { item: workTarget.id } : {} });
    } catch (error) {
      const status = (error as { status?: unknown })?.status;
      const isKnownCode = error instanceof Error && /^(?:LIBRARY|BOOKSHELF|INVALID_BOOKSHELF|WEB_CLIP)_[A-Z0-9_]+$/.test(error.message);
      const message = isKnownCode ? error.message : t('files.vault.readError');
      if (id && valid()) webview.current?.injectJavaScript(workbenchReplyScript({ id, error: message, ...(typeof status === 'number' && Number.isInteger(status) ? { status } : {}) }));
    }
  };
  const isBookshelfReading = screen === 'bookshelf' && bookshelfImmersive;
  const isBookshelfPhone = screen === 'bookshelf' && mobileLayout === 'compact' && !isBookshelfReading;
  const isDashboardPhone = screen === 'dashboard' && mobileLayout === 'compact';
  const isStitchPhoneHeader = isBookshelfPhone || isDashboardPhone || isBookshelfReading;
  const isPersistentPadEdgeToEdge = (mobileLayout === 'regular' && !!navigation?.persistent) || isBookshelfReading;
  const canPopStack = router.canGoBack();
  const hasInnerSwipeBack = isBookshelfReading || readerLayer.active || subviewLayer.active;
  const swipeBackEnabled = hasInnerSwipeBack || canPopStack;
  const swipeBackEdgeWidth = isBookshelfReading
    ? (bookshelfZoomed ? 28 : undefined)
    : readerLayer.active
      ? (readerLayer.edgeOnly ? 28 : undefined)
      : subviewLayer.active
        ? (subviewLayer.edgeOnly ? 28 : undefined)
        : screen === undefined
          ? 28
          : undefined;
  const handleSwipeBack = useCallback(() => {
    if (isBookshelfReading || readerLayer.active) {
      webview.current?.injectJavaScript("window.dispatchEvent(new Event('umeda-reader-close'));true;");
      return;
    }
    if (subviewLayer.active) {
      webview.current?.injectJavaScript("window.dispatchEvent(new Event('umeda-dashboard-close-subview'));true;");
      return;
    }
    requestLeave(goHome);
  }, [isBookshelfReading, readerLayer.active, subviewLayer.active, requestLeave]);
  const toggleBookshelfPhoneSearch = () => {
    setBookshelfSearchActive(prev => !prev);
    webview.current?.injectJavaScript("window.dispatchEvent(new Event('umeda-bookshelf-toggle-search'));true;");
  };
  const triggerDashboardRefresh = () => {
    webview.current?.injectJavaScript("window.dispatchEvent(new Event('umeda-dashboard-refresh'));true;");
  };

  return <View style={[styles.root, { backgroundColor: colors.surface, paddingBottom: isBookshelfReading ? 0 : insets.bottom, paddingTop: isPersistentPadEdgeToEdge || isStitchPhoneHeader ? insets.top : 0 }]}>
    <Stack.Screen options={{ gestureEnabled: false }} />
    {isBookshelfPhone ? (
      <View testID="bookshelf.phoneHeader" style={themed.phoneTopBar}>
        <HomeHeaderGlassButton
          accessibilityLabel={navigation?.openMenu && !navigation.persistent ? t('devices.list.a11y.openMenu') : t('umedaWork.back')}
          onPress={navigation?.openMenu && !navigation.persistent ? navigation.openMenu : () => requestLeave(goHome)}
          testID={navigation?.openMenu && !navigation.persistent ? 'home.primaryMenu' : 'bookshelf.phoneBack'}
        >
          {navigation?.openMenu && !navigation.persistent ? (
            <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          ) : (
            <ChevronLeft color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          )}
        </HomeHeaderGlassButton>
        <Text numberOfLines={1} style={themed.phoneHeaderTitle}>{t('umedaWork.bookshelf')}</Text>
        <HomeHeaderGlassButton
          accessibilityLabel={t('umedaWork.search')}
          onPress={toggleBookshelfPhoneSearch}
          testID="bookshelf.phoneSearchToggle"
        >
          <Search color={bookshelfSearchActive ? colors.activeGlyph : colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
        </HomeHeaderGlassButton>
      </View>
    ) : isDashboardPhone ? (
      <View testID="dashboard.phoneHeader" style={themed.phoneTopBar}>
        <HomeHeaderGlassButton
          accessibilityLabel={navigation?.openMenu && !navigation.persistent ? t('devices.list.a11y.openMenu') : t('umedaWork.back')}
          onPress={navigation?.openMenu && !navigation.persistent ? navigation.openMenu : () => requestLeave(goHome)}
          testID={navigation?.openMenu && !navigation.persistent ? 'home.primaryMenu' : 'dashboard.phoneBack'}
        >
          {navigation?.openMenu && !navigation.persistent ? (
            <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          ) : (
            <ChevronLeft color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          )}
        </HomeHeaderGlassButton>
        <View style={themed.phoneTitleRow}>
          <Text numberOfLines={1} style={themed.phoneTitleText}>{t('umedaWork.workbench')}</Text>
          <View style={themed.phoneSyncDot} />
        </View>
        <HomeHeaderGlassButton
          accessibilityLabel={t('umedaWork.retry')}
          onPress={triggerDashboardRefresh}
          testID="dashboard.phoneRefresh"
        >
          <RefreshCw color={colors.textPrimary} size={iconSize.md} strokeWidth={iconStroke.regular} />
        </HomeHeaderGlassButton>
      </View>
    ) : !isPersistentPadEdgeToEdge ? (
      <SimpleStackHeader
        title={screen === 'dashboard' ? t('umedaWork.workbench') : screen === 'bookshelf' ? t('umedaWork.bookshelf') : t('umedaWork.kos')}
        onBack={() => requestLeave(goHome)}
        leading={!initialInbox && navigation?.openMenu && !navigation.persistent ? (
          <HomeHeaderGlassButton accessibilityLabel={t('devices.list.a11y.openMenu')} onPress={navigation.openMenu} testID="home.primaryMenu">
            <Menu color={colors.textPrimary} size={iconSize.action} strokeWidth={iconStroke.regular} />
          </HomeHeaderGlassButton>
        ) : undefined}
      />
    ) : null}
    {route?.authMode === 'none' ? <SwipeBackContainer enabled={swipeBackEnabled} edgeWidth={swipeBackEdgeWidth} onSwipeBack={handleSwipeBack} testID="workbench.swipeBack">
      <WebView key={`${scope}:${owner.generation}:${generation}:${initialInbox}`} ref={webview} source={source} style={styles.webview}
        onLoadStart={() => { ready.current = false; setBookshelfImmersive(false); setBookshelfZoomed(false); setReaderLayer({ active: false, edgeOnly: false }); setSubviewLayer({ active: false, edgeOnly: false }); }}
        onLoad={() => { ready.current = true; webview.current?.injectJavaScript(themeAndLayoutScript); }} onError={() => { ready.current = false; }}
        onContentProcessDidTerminate={() => { ready.current = false; webview.current?.reload(); }}
        injectedJavaScriptBeforeContentLoaded={boot} onMessage={event => { void handle(event); }}
        originWhitelist={['*']} onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url.startsWith('https://umeda-workbench.invalid/')
          || (request.isTopFrame === false && (request.url === 'about:srcdoc' || request.url.startsWith('blob:https://umeda-workbench.invalid/')))}
        allowsBackForwardNavigationGestures={false}
        allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false}
        setSupportMultipleWindows={false} javaScriptCanOpenWindowsAutomatically={false} automaticallyAdjustContentInsets={false} />
    </SwipeBackContainer>
      : <Text>{t('files.vault.empty')}</Text>}
  </View>;
}
const styles = StyleSheet.create({ root: { flex: 1 }, webview: { flex: 1, backgroundColor: 'transparent' } });
const makeThemedStyles = (colors: ThemeColors) => StyleSheet.create({
  phoneTopBar: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs,
    backgroundColor: colors.surface,
  },
  phoneHeaderTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  phoneTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  phoneTitleText: {
    fontSize: typeScale.subtitle,
    lineHeight: lineHeight.subtitle,
    fontWeight: fontWeight.semibold,
    color: colors.textPrimary,
  },
  phoneSyncDot: {
    width: 6,
    height: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.statusDone,
  },
});
