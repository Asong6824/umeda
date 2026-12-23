import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { CREATION_VAULT_ID } from '@umeda/device-link';
import { getMobileAuthOwner, subscribeMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { useSelfHostedRelayRouteGeneration } from '@/device-link/selfHostedRelay';
import { subscribeVaultChanges } from '@/vault/events';
import { mobileCreation, stopMobileCreation } from './runtime';

/** Lifecycle adapter only; durable SQLite state & Vault sync live in runtime.ts. */
export function CreationRuntimeBridge() {
  const owner = useSyncExternalStore(subscribeMobileAuthOwner, getMobileAuthOwner);
  const generation = useSelfHostedRelayRouteGeneration();

  useEffect(() => {
    const creation = mobileCreation();
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') creation?.wake();
      else creation?.pause();
    });
    const stopVaultNotice = subscribeVaultChanges((vaultId) => {
      if (vaultId === CREATION_VAULT_ID) {
        mobileCreation()?.wake();
      }
    });
    return () => {
      appSub.remove();
      stopVaultNotice();
      if (creation) stopMobileCreation(creation);
    };
  }, [owner.accountKey, owner.generation, generation]);

  return null;
}
