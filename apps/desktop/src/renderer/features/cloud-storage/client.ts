import { useCallback, useEffect, useState } from 'react';
import type { CloudStorageRequest, CloudStorageResponse, CloudStorageStatus } from '@umeda/maker-shared/cloud-storage';

export async function requestCloudStorage(request: CloudStorageRequest): Promise<CloudStorageResponse> {
  return window.electronAPI.cloudStorage.execute(request);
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
