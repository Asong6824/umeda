import { useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import { useRouter, useSegments } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { UMEDA_SHORTCUT_START_CAPABILITY, UMEDA_SHORTCUT_TEXT_MAX_BYTES, UMEDA_SHORTCUT_MODEL } from '@cindy/device-link';
import { parseGhostCommandWord } from '@cindy/maker-shared/ghost-command';

import { useAuth } from '@/auth/AuthContext';
import { useDeviceLink } from '@/device-link/DeviceLinkContext';
import { toDeviceListItems } from '@/device-link/devices';
import { useRevokedDevices } from '@/device-link/revokedDevicesStore';
import { readNewSessionPreferences } from '@/session/newSessionPreferenceStore';
import { getMobileAuthOwner, isMobileAuthOwnerCurrent, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import {
  consumeIncomingShareBatch,
  discardIncomingShareBatch,
  getShortcutRunBatch,
  incomingShareText,
  receiveIncomingShare,
  selectIncomingShareDestination,
  shortcutRunDestination,
  shortcutRunSessionId,
  useIncomingShareBatch,
  watchIncomingShareAccount,
} from '@/session/incomingShare';
import { mobileDurableOutbox } from '@/session/mobileDurableOutbox';
import { DEFAULT_NEW_SESSION_DRAFT } from '@/session/newSession';
import { buildOutboxItem } from '@/session/sessionOutbox';
import { extractMobileSessionReferences } from '@/session/sessionReferences';
import { mobileDebugLog } from '@/debug/mobileDebugLog';
import { humanizeRemoteError } from '@/device-link/remoteStatus';
import { withTransientRemoteRetry } from '@/device-link/remoteRetry';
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
  const { getPresenceAvailability, openLink, readDeviceList, status, connectionEpoch } = useDeviceLink();
  const revoked = useRevokedDevices();
  const segments = useSegments();
  const batch = useIncomingShareBatch();
  const { i18n } = useTranslation();
  const localInFlight = useRef(new Set<string>());
  const presentedBatchId = useRef<string | null>(null);
  const currentBatch = useRef<typeof batch>(null);
  const deferredLocalShare = useRef<string | null>(null);
  const [resumeLocalShare, setResumeLocalShare] = useState(0);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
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
          setForeground(state === 'active');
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
    const isLocalShortcut = auth.isLocalMode && !!batch.source;
    if (auth.initialized && auth.isLocalMode && !isLocalShortcut && !batch.destination && presentedBatchId.current !== batch.id) {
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
      || (!auth.isAuthenticated && !isLocalShortcut)
      || segments[0] === '(auth)'
      || !!batch.destination
      || presentedBatchId.current === batch.id
    ) {
      return;
    }
    if (isLocalShortcut && batch.source === 'shortcut-run') return;
    if (segments.join('/') === 'incoming-share') {
      presentedBatchId.current = batch.id;
      return;
    }
    // A storage error leaves the batch pending. Let the user leave the error
    // screen and return to retry instead of repeatedly forcing it back open.
    presentedBatchId.current = batch.id;
    router.navigate('/incoming-share');
  }, [auth.initialized, auth.isAuthenticated, auth.isLocalMode, batch, i18n.language, resumeLocalShare, router, segments]);

  useEffect(() => {
    if (!auth.initialized || !auth.isLocalMode || batch?.source !== 'shortcut-run'
      || status !== 'online' || !foreground
      || batch.destination || presentedBatchId.current === batch.id) return;
    let active = true;
    const current = () => active && AppState.currentState === 'active'
      && currentBatch.current?.id === batch.id && isMobileAuthOwnerCurrent(batch.owner);
    const chooseManually = () => {
      if (!current()) return;
      presentedBatchId.current = batch.id;
      router.navigate('/incoming-share');
    };
    const started = Date.now();
    void (async () => {
      const accountId = batch.owner.accountKey;
      const sessionId = shortcutRunSessionId(batch.id);
      const [, preferences] = await Promise.all([
        accountId && sessionId ? mobileDurableOutbox.activate(accountId) : undefined,
        readNewSessionPreferences(),
      ]);
      if (!current()) return;
      const openOwnedTask = (id: string, deviceId: string, name?: string) => {
        presentedBatchId.current = batch.id;
        const mayNavigate = AppState.currentState === 'active' && currentBatch.current?.id === batch.id;
        try { consumeIncomingShareBatch(batch.id); } catch { /* The durable ledger owns this recording. */ }
        if (mayNavigate) router.push({ pathname: '/sessions/[sessionId]', params: { sessionId: id, deviceId, deviceName: name } });
      };
      const existing = sessionId && accountId ? mobileDurableOutbox.getSnapshot().find(record => record.accountId === accountId
        && record.item.sessionId === sessionId && record.item.clientId === sessionId) : undefined;
      if (existing) return openOwnedTask(existing.item.sessionId, existing.deviceId, existing.creation?.deviceName);
      const preferred = preferences.device;
      let target = preferred?.deviceId && !revoked.has(preferred.deviceId)
        && getPresenceAvailability?.(preferred.deviceId) === true ? preferred : undefined;
      if (!target) {
        const directory = await readDeviceList();
        if (!current()) return;
        if (directory.stale) return chooseManually();
        const options = toDeviceListItems(directory.devices, Date.now(), revoked).filter(item => item.canOpen);
        target = (options.find(item => item.device.deviceId === preferred?.deviceId)
          ?? (options.length === 1 ? options[0] : undefined))?.device;
      }
      if (!target) return chooseManually();
      const { deviceId, name } = target;
      const selectedAt = Date.now();
      const text = incomingShareText(batch.payloads).trim();
      const isPlain = text && new TextEncoder().encode(text).length <= UMEDA_SHORTCUT_TEXT_MAX_BYTES
        && !parseGhostCommandWord(text) && !extractMobileSessionReferences(text, () => undefined).length;
      // Compatibility is decided before any send. Existing links cache the handshake.
      const fast = isPlain && accountId && sessionId && (await withTransientRemoteRetry(() => {
        if (!current()) throw new Error('Shortcut handoff superseded');
        return openLink(deviceId);
      }, { maxAttempts: 2 })).capabilities?.includes(UMEDA_SHORTCUT_START_CAPABILITY);
      if (!current()) return;
      const openedAt = Date.now();
      if (!current() || !selectIncomingShareDestination(batch.id, shortcutRunDestination(deviceId))) return;
      presentedBatchId.current = batch.id;
      const openLegacy = () => router.push({ pathname: '/sessions/new', params: { deviceId, deviceName: name, shortcutRunId: batch.id } });
      const run = fast ? getShortcutRunBatch(batch.id, deviceId) : null;
      if (!run) return openLegacy();
      try {
        await mobileDurableOutbox.add({
          version: 1, accountId, deviceId, createdAt: openedAt, state: 'queued', uploads: [],
          enqueueStarted: false, clearBoundaryMs: null,
          shortcutStart: { recordedAt: batch.recordedAt },
          creation: {
            draft: { ...DEFAULT_NEW_SESSION_DRAFT, agentKind: 'codex', workspaceKind: 'dialogue', model: UMEDA_SHORTCUT_MODEL, firstMessage: text },
            deviceName: name, planModeArm: false, restorePermissionMode: null,
          },
          item: buildOutboxItem({
            sessionId: run.sessionId, clientId: run.sessionId, text, permissionModeAtSend: 'auto',
            readyAttachments: [], claimedUploads: [],
          }),
        });
      } catch (error) {
        if (!isMobileAuthOwnerCurrent(batch.owner)) return;
        Alert.alert(i18n.t('session.outbox.restoreFailed'), humanizeRemoteError(error));
        // The native file remains available for the legacy form's durable handoff.
        if (AppState.currentState === 'active' && getShortcutRunBatch(batch.id, deviceId)) openLegacy();
        return;
      }
      if (!isMobileAuthOwnerCurrent(batch.owner)) return;
      mobileDebugLog('debug', 'new-session', 'shortcut stored', {
        client: run.sessionId.slice(0, 8), selectMs: selectedAt - started,
        linkMs: openedAt - selectedAt, storeMs: Date.now() - openedAt,
      });
      openOwnedTask(run.sessionId, deviceId, name);
    })().catch(() => chooseManually());
    return () => { active = false; };
  }, [auth.initialized, auth.isLocalMode, batch, connectionEpoch, foreground, getPresenceAvailability,
    i18n, openLink, readDeviceList, revoked, router, status]);

  return null;
}
