import { useEffect, useState } from 'react';
import type { CreationRequest, CreationResponse, CreationStudioApi } from '@umeda/maker-shared/creation-studio';

const availabilityCache = new WeakMap<CreationStudioApi, boolean>();
const pendingAvailability = new WeakMap<CreationStudioApi, Promise<boolean>>();

function fetchAvailability(api: CreationStudioApi, force = false): Promise<boolean> {
  if (force) {
    availabilityCache.delete(api);
    pendingAvailability.delete(api);
  }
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
      if (pendingAvailability.get(api) === req) {
        pendingAvailability.delete(api);
      }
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
    const refresh = (force = false) => {
      void fetchAvailability(currentApi, force).then((value) => {
        if (live) setAvailable(value);
      });
    };
    refresh(false);
    const unsubRelay = window.electronAPI?.selfHostedRelay?.onChanged?.(() => {
      refresh(true);
    });
    return () => {
      live = false;
      unsubRelay?.();
    };
  }, [api]);

  return available;
}

export function useCreationAvailable(): boolean {
  return useCreationAvailability() === true;
}

export async function requestCreation(request: CreationRequest): Promise<CreationResponse> {
  return window.electronAPI.creationStudio.execute(request);
}
