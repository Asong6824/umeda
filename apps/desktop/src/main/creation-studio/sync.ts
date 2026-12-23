import { createHash } from 'node:crypto';
import { net } from 'electron';
import { CREATION_VAULT_ID, CREATION_VAULT_NAME, VaultClient } from '@umeda/device-link';
import { syncCreationVault } from '@umeda/maker-shared/creation-vault-sync';
import { createWorkSyncLoop } from '@umeda/maker-shared/work-sync';
import { activeOwnerScopeKey, getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from '../appSessionState';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { createLogger } from '../logger';
import { getCreationStudioStore } from './service';

const log = createLogger('creation-sync');

const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

let notify: (() => void) | undefined;
let loop: ReturnType<typeof createWorkSyncLoop> | undefined;

export function configureCreationSyncNotification(listener: () => void): void {
  notify = listener;
}

export function wakeCreationSync(): void {
  loop?.wake();
}

export function startCreationSync(allowed: () => boolean): { stop(): void } {
  loop?.stop();
  const instance = createWorkSyncLoop(
    async (alive) => {
      const owner = activeOwnerScopeKey();
      const stamp = getActiveDataOwnerPushStamp();
      const route = activeSelfHostedRelay();
      if (!owner || !route || route.authMode !== 'none' || !allowed()) return false;

      const current = () =>
        alive()
        && allowed()
        && !isAppSessionBoundaryPending()
        && owner === activeOwnerScopeKey()
        && stamp.ownerGeneration === getActiveDataOwnerPushStamp().ownerGeneration
        && route.baseUrl === activeSelfHostedRelay()?.baseUrl
        && route.relayId === activeSelfHostedRelay()?.relayId;

      const store = getCreationStudioStore();
      // Use Electron's app network stack so system proxy configuration is honored.
      const vault = new VaultClient(
        route.baseUrl,
        ((input, init) => net.fetch(String(input), init as Parameters<typeof net.fetch>[1])) as typeof fetch,
        sha256Hex,
      );

      return syncCreationVault({
        scope: JSON.stringify([route.baseUrl, route.relayId]),
        store,
        vault,
        vaultId: CREATION_VAULT_ID,
        vaultName: CREATION_VAULT_NAME,
        current,
        changed: () => {
          if (current()) notify?.();
        },
      });
    },
    (error) => {
      log.warn('creation sync paused; local edits remain queued', {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  );
  loop = instance;
  instance.wake();
  return {
    stop() {
      instance.stop();
      if (loop === instance) loop = undefined;
    },
  };
}
