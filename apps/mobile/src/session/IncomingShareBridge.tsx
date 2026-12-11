import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { useRouter, useSegments } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthContext';
import { getMobileAuthOwner, isMobileAuthOwnerCurrent, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import {
  consumeIncomingShareBatch,
  discardIncomingShareBatch,
  receiveIncomingShare,
  useIncomingShareBatch,
  watchIncomingShareAccount,
} from '@/session/incomingShare';
import { mobileLibrary } from '@/vault/runtime';
import { webClipFromShare, type WebClipResult } from '../../../../packages/kos-workbench/src/library/webClip';
import { t as libraryText } from '../../../../packages/kos-workbench/src/messages';

/**
 * 根级 Share Extension 桥：个人模式把网页交给本机资料库，普通模式保留目标选择。
 * 本机保存或目标编辑器领取成功后才清除原生 payload。
 */
export function IncomingShareBridge() {
  const auth = useAuth();
  const router = useRouter();
  const segments = useSegments();
  const batch = useIncomingShareBatch();
  const { i18n } = useTranslation();
  const localInFlight = useRef(new Set<string>());
  const presentedBatchId = useRef<string | null>(null);
  const currentBatch = useRef<typeof batch>(null);
  const deferredLocalShare = useRef<string | null>(null);
  const [resumeLocalShare, setResumeLocalShare] = useState(0);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let active = true;
    const initialOwner = getMobileAuthOwner();
    let stopWatchingAccount: (() => void) | undefined;
    let subscriptions: Array<{ remove(): void }> = [];
    void import('@/session/incomingShareNative').then((sharing) => {
      if (!active) return;
      stopWatchingAccount = watchIncomingShareAccount(sharing, initialOwner);
      let refreshing = false;
      let refreshQueued = false;
      const refresh = () => {
        refreshQueued = true;
        if (refreshing) return;
        refreshing = true;
        void (async () => {
          try {
            // Foreground and URL are notifications of the same native inbox.
            // Serialize them; neither event can reset a user's chosen target.
            while (active && refreshQueued) {
              refreshQueued = false;
              try {
                const { cleanupExpiredIncomingShares } = await import('@/session/incomingShareCleanup');
                await cleanupExpiredIncomingShares();
              } catch { /* Older binaries may not expose the shared container. */ }
              if (!active) return;
              try { await receiveIncomingShare(sharing); }
              catch { /* Preserve the native inbox for the next foreground/retry. */ }
            }
          } finally { refreshing = false; }
        })();
      };
      subscriptions = [
        AppState.addEventListener('change', (state) => {
          if (state !== 'active') return;
          refresh();
          if (deferredLocalShare.current && currentBatch.current?.id === deferredLocalShare.current) {
            presentedBatchId.current = null;
            deferredLocalShare.current = null;
            setResumeLocalShare(value => value + 1);
          }
        }),
        Linking.addEventListener('url', ({ url }) => {
          if (/^[a-z][a-z0-9+.-]*:\/\/expo-sharing(?:[/?#]|$)/i.test(url)) refresh();
        }),
        { remove: subscribeMobileAuthOwner(() => {
          if (!getMobileAuthOwner().switching && AppState.currentState === 'active') refresh();
        }) },
      ];
      refresh();
    }).catch(() => undefined);
    return () => {
      active = false;
      stopWatchingAccount?.();
      subscriptions.forEach((subscription) => subscription.remove());
    };
  }, []);

  useEffect(() => {
    currentBatch.current = batch;
    if (deferredLocalShare.current !== batch?.id) deferredLocalShare.current = null;
    if (!batch) {
      presentedBatchId.current = null;
      return;
    }
    if (auth.initialized && auth.isLocalMode && !batch.destination && presentedBatchId.current !== batch.id) {
      const label = (key: Parameters<typeof libraryText>[0]) => libraryText(key, i18n.language);
      const clip = webClipFromShare(batch.payloads);
      // An explicitly shared link is saved without opening a composer or an Agent.
      const save = async () => {
        if (!clip || localInFlight.current.has(batch.id) || currentBatch.current?.id !== batch.id || !isMobileAuthOwnerCurrent(batch.owner)) return;
        localInFlight.current.add(batch.id);
        try {
          const library = mobileLibrary();
          if (!library) throw new Error('WEB_CLIP_VAULT_REQUIRED');
          const { result } = await library.call({ command: 'saveWebClip', args: { clip } }) as { result: WebClipResult };
          if (!consumeIncomingShareBatch(batch.id)) return;
          Alert.alert(label(result.outcome === 'existing' ? 'webClipExists' : result.kind === 'excerpt' ? 'webClipExcerptSaved' : 'webClipLinkSaved'), undefined,
            [{ text: label('close'), style: 'cancel' }, { text: label('openInbox'), onPress: () => router.navigate({ pathname: '/vault', params: { view: 'inbox' } }) }]);
        } catch (error) {
          if (!isMobileAuthOwnerCurrent(batch.owner)) return;
          const code = error instanceof Error ? error.message : '';
          const unavailable = code === 'WEB_CLIP_VAULT_REQUIRED' || code === 'WEB_CLIP_VAULT_AMBIGUOUS';
          Alert.alert(label(unavailable ? 'webClipNoVault' : 'webClipSaveFailed'),
            label(code === 'WEB_CLIP_VAULT_AMBIGUOUS' ? 'webClipMultipleVaults' : unavailable ? 'webClipChooseVault' : 'webClipShareKept'),
            [{ text: label('close'), style: 'cancel', onPress: () => { deferredLocalShare.current = batch.id; } },
              { text: label('retryWebClip'), onPress: () => void save() }]);
        } finally { localInFlight.current.delete(batch.id); }
      };
      presentedBatchId.current = batch.id;
      if (clip) void save();
      else Alert.alert(label('webClipSharedUnsupported'), undefined,
        [{ text: label('cancel'), style: 'cancel', onPress: () => { deferredLocalShare.current = batch.id; } },
          { text: label('discardWebClipShare'), style: 'destructive', onPress: () => {
            try { discardIncomingShareBatch(batch.id); } catch { deferredLocalShare.current = batch.id; }
          } }]);
      return;
    }
    if (
      !auth.initialized
      || !auth.isAuthenticated
      || segments[0] === '(auth)'
      || !!batch.destination
      || presentedBatchId.current === batch.id
    ) {
      return;
    }
    if (segments.join('/') === 'incoming-share') {
      presentedBatchId.current = batch.id;
      return;
    }
    // A storage error leaves the batch pending. Let the user leave the error
    // screen and return to retry instead of repeatedly forcing it back open.
    presentedBatchId.current = batch.id;
    router.navigate('/incoming-share');
  }, [auth.initialized, auth.isAuthenticated, auth.isLocalMode, batch, i18n.language, resumeLocalShare, router, segments]);

  return null;
}
