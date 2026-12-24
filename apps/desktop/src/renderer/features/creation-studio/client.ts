import { useEffect, useState } from 'react';
import type { CreationRequest, CreationResponse, CreationStudioApi } from '@umeda/maker-shared/creation-studio';

const availabilityCache = new WeakMap<CreationStudioApi, boolean>();
const pendingAvailability = new WeakMap<CreationStudioApi, Promise<boolean>>();

function fetchAvailability(api: CreationStudioApi): Promise<boolean> {
  const existing = pendingAvailability.get(api);
  if (existing) return existing;
  const req = api
    .available()
    .then((value) => {
      availabilityCache.set(api, value);
      return value;
    })
    .catch(() => {
      availabilityCache.set(api, false);
      return false;
    })
    .finally(() => {
      pendingAvailability.delete(api);
    });
  pendingAvailability.set(api, req);
  return req;
}

export function useCreationAvailability(): boolean | null {
  const api = window.electronAPI?.creationStudio;
  const [available, setAvailable] = useState<boolean | null>(() => {
    if (!api) return false;
    return availabilityCache.get(api) ?? null;
  });

  useEffect(() => {
    let live = true;
    const currentApi = window.electronAPI?.creationStudio;
    if (!currentApi) {
      setAvailable(false);
      return undefined;
    }
    const cached = availabilityCache.get(currentApi);
    if (cached !== undefined) {
      setAvailable(cached);
    }
    void fetchAvailability(currentApi).then((value) => {
      if (live) setAvailable(value);
    });
    return () => { live = false; };
  }, [api]);

  return available;
}

export function useCreationAvailable(): boolean {
  return useCreationAvailability() === true;
}

export async function requestCreation(request: CreationRequest): Promise<CreationResponse> {
  return window.electronAPI.creationStudio.execute(request);
}
