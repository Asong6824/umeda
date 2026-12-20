import { useEffect, useState } from 'react';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';

export function useCreationAvailability(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    setAvailable(null);
    const api = window.electronAPI?.creationStudio;
    if (api) {
      void api.available()
        .then((value) => { if (live) setAvailable(value); })
        .catch(() => { if (live) setAvailable(false); });
    } else {
      setAvailable(false);
    }
    return () => { live = false; };
  }, []);
  return available;
}

export function useCreationAvailable(): boolean {
  return useCreationAvailability() === true;
}

export async function requestCreation(request: CreationRequest): Promise<CreationResponse> {
  return window.electronAPI.creationStudio.execute(request);
}
