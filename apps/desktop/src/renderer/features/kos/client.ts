import { useEffect, useState } from 'react';

export function useKosAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const api = window.electronAPI?.kosLibrary;
    if (!api) { setAvailable(false); return; }
    void api.available().then(value => { if (live) setAvailable(value); }).catch(() => { if (live) setAvailable(false); });
    return () => { live = false; };
  }, []);
  return available;
}
