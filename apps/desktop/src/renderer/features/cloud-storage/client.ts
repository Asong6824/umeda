import { useCallback, useEffect, useState } from 'react';
import type { CloudStorageApi, CloudStorageRequest, CloudStorageResponse, CloudStorageStatus } from '@umeda/maker-shared/cloud-storage';

const cloudAvailabilityCache = new WeakMap<CloudStorageApi, boolean>();
const pendingCloudAvailability = new WeakMap<CloudStorageApi, Promise<boolean>>();

function fetchCloudAvailability(api: CloudStorageApi): Promise<boolean> {
  const existing = pendingCloudAvailability.get(api);
  if (existing) return existing;
  const req = api
    .available()
    .then((ok) => {
      cloudAvailabilityCache.set(api, ok);
      return ok;
    })
    .catch(() => {
      cloudAvailabilityCache.set(api, false);
      return false;
    })
    .finally(() => {
      pendingCloudAvailability.delete(api);
    });
  pendingCloudAvailability.set(api, req);
  return req;
}

export async function requestCloudStorage(request: CloudStorageRequest): Promise<CloudStorageResponse> {
  return window.electronAPI.cloudStorage.execute(request);
}

/**
 * Lightweight availability-only hook (does NOT invoke `status`, Keychain decrypt, or Google Drive API).
 * Prefer this over `useCloudStorageStatus()` whenever a surface only needs to gate an entry button.
 */
export function useCloudStorageAvailable(): boolean {
  const api = window.electronAPI?.cloudStorage;
  const [available, setAvailable] = useState<boolean>(() => {
    if (!api) return false;
    return cloudAvailabilityCache.get(api) ?? false;
  });

  useEffect(() => {
    let live = true;
    const currentApi = window.electronAPI?.cloudStorage;
    if (!currentApi) {
      setAvailable(false);
      return undefined;
    }
    const cached = cloudAvailabilityCache.get(currentApi);
    if (cached !== undefined) setAvailable(cached);
    void fetchCloudAvailability(currentApi).then((ok) => {
      if (live) setAvailable(ok);
    });
    return () => { live = false; };
  }, [api]);

  return available;
}

export function useCloudStorageStatus(): {
  available: boolean;
  status: CloudStorageStatus | null;
  loading: boolean;
  refresh: () => Promise<void>;
} {
  const [available, setAvailable] = useState(false);
  const [status, setStatus] = useState<CloudStorageStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.cloudStorage;
    if (!api) {
      setAvailable(false);
      setStatus(null);
      setLoading(false);
      return;
    }
    try {
      const ok = await api.available();
      setAvailable(ok);
      if (!ok) {
        setStatus(null);
        return;
      }
      const res = await api.execute({ operation: 'status' });
      if (res.status) setStatus(res.status);
    } catch {
      // keep previous status on transient refresh error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const api = window.electronAPI?.cloudStorage;
    if (!api) return;
    return api.onChanged(() => {
      void refresh();
    });
  }, [refresh]);

  return { available, status, loading, refresh };
}
