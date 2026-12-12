import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { useRootNavigationState } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { UMEDA_STANDALONE } from '@/config/standalone';
import { useAuth } from '@/auth/AuthContext';
import { watchUmedaShortcutDrafts } from './umedaShortcutDraftInbox';

export function UmedaShortcutDraftBridge() {
  return UMEDA_STANDALONE && Platform.OS === 'ios' ? <ShortcutDraftReader /> : null;
}

function ShortcutDraftReader() {
  const { initialized, isLocalMode } = useAuth();
  const navigationReady = !!useRootNavigationState()?.key;
  const { t } = useTranslation();
  useEffect(() => {
    if (!initialized || !isLocalMode || !navigationReady) return;
    const reportError = () => Alert.alert(t('session.shortcutDraft.unavailable'));
    let inbox: ReturnType<typeof watchUmedaShortcutDrafts> | undefined;
    const stopWatching = () => {
      inbox?.remove();
      inbox = undefined;
    };
    const startWatching = () => {
      if (inbox) return;
      try { inbox = watchUmedaShortcutDrafts(reportError); }
      catch { reportError(); }
    };
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') startWatching();
      else stopWatching();
    });
    if (AppState.currentState === 'active') startWatching();
    return () => { subscription.remove(); stopWatching(); };
  }, [initialized, isLocalMode, navigationReady, t]);

  return null;
}
