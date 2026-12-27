import { useEffect, useState } from 'react';

type ElectronApiRoot = NonNullable<Window['electronAPI']>;

const kosAvailabilityCache = new WeakMap<ElectronApiRoot, boolean>();
const pendingKosAvailability = new WeakMap<ElectronApiRoot, Promise<boolean>>();

function fetchKosAvailability(root: ElectronApiRoot, force = false): Promise<boolean> {
  const api = root.kosLibrary;
  if (!api) return Promise.resolve(false);
  if (force) {
    kosAvailabilityCache.delete(root);
    pendingKosAvailability.delete(root);
  }
  const existing = pendingKosAvailability.get(root);
  if (existing) return existing;
  const req = api
    .available()
    .then(value => {
      kosAvailabilityCache.set(root, value);
      return value;
    })
    .catch(() => {
      kosAvailabilityCache.set(root, false);
      return false;
    })
    .finally(() => {
      if (pendingKosAvailability.get(root) === req) {
        pendingKosAvailability.delete(root);
      }
    });
  pendingKosAvailability.set(root, req);
  return req;
}

export function useKosAvailable(): boolean | null {
  // Key cache & effect deps by the root `window.electronAPI` object (not `.kosLibrary`),
  // because proxy-based harnesses (e.g. ui:check) wrap nested namespaces per property read.
  const root = window.electronAPI;
  const hasApi = Boolean(root?.kosLibrary);
  const [available, setAvailable] = useState<boolean | null>(() => {
    if (!root || !hasApi) return false;
    return kosAvailabilityCache.get(root) ?? null;
  });
  useEffect(() => {
    let live = true;
    const currentRoot = window.electronAPI;
    if (!currentRoot?.kosLibrary) {
      setAvailable(false);
      return undefined;
    }
    const cached = kosAvailabilityCache.get(currentRoot);
    setAvailable(cached ?? null);
    const refresh = (force = false) => {
      void fetchKosAvailability(currentRoot, force).then(value => {
        if (live) setAvailable(value);
      });
    };
    refresh(false);
    const unsubRelay = currentRoot.selfHostedRelay?.onChanged?.(() => {
      refresh(true);
    });
    return () => {
      live = false;
      unsubRelay?.();
    };
  }, [root, hasApi]);
  return available;
}

let kosPagePreloaded = false;
function preloadKosPageShell(): void {
  if (kosPagePreloaded) return;
  kosPagePreloaded = true;
  void import('./KosPage').catch(() => {
    kosPagePreloaded = false;
  });
}

let workbenchPreloaded = false;
export function preloadWorkbenchRoute(): void {
  preloadKosPageShell();
  if (workbenchPreloaded) return;
  workbenchPreloaded = true;
  void import('@umeda/kos-workbench/ui/DashboardApp').catch(() => {
    workbenchPreloaded = false;
  });
}

let kosPreloaded = false;
export function preloadKosRoute(): void {
  preloadKosPageShell();
  if (kosPreloaded) return;
  kosPreloaded = true;
  void import('@umeda/kos-workbench/ui/KnowledgeApp').catch(() => {
    kosPreloaded = false;
  });
}

let bookshelfPreloaded = false;
export function preloadBookshelfRoute(): void {
  preloadKosPageShell();
  if (bookshelfPreloaded) return;
  bookshelfPreloaded = true;
  void import('@umeda/kos-workbench/ui/BookshelfApp').catch(() => {
    bookshelfPreloaded = false;
  });
}
