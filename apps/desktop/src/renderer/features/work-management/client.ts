import type { WorkManagementRequest, WorkManagementResponse, WorkOwnerStamp } from '@umeda/maker-shared/work-management';
import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';

type ElectronApiRoot = NonNullable<Window['electronAPI']>;

const availabilityCache = new WeakMap<ElectronApiRoot, Map<string, boolean>>();
const pendingAvailability = new WeakMap<ElectronApiRoot, Map<string, Promise<boolean>>>();

function ownerCacheKey(owner: WorkOwnerStamp): string {
  return `${owner.dataOwnerId ?? ''}:${owner.ownerGeneration ?? 0}`;
}

function getCachedAvailability(root: ElectronApiRoot, owner: WorkOwnerStamp): boolean | undefined {
  return availabilityCache.get(root)?.get(ownerCacheKey(owner));
}

function fetchWorkAvailability(root: ElectronApiRoot, owner: WorkOwnerStamp, force = false): Promise<boolean> {
  const api = root.workManagement;
  if (!api) return Promise.resolve(false);
  const key = ownerCacheKey(owner);
  let pendingMap = pendingAvailability.get(root);
  let cacheMap = availabilityCache.get(root);
  if (force) {
    cacheMap?.delete(key);
    pendingMap?.delete(key);
  }
  const existing = pendingMap?.get(key);
  if (existing) return existing;
  if (!pendingMap) {
    pendingMap = new Map();
    pendingAvailability.set(root, pendingMap);
  }
  if (!cacheMap) {
    cacheMap = new Map();
    availabilityCache.set(root, cacheMap);
  }
  const req = api
    .available(owner)
    .then(value => {
      cacheMap.set(key, value);
      return value;
    })
    .catch(() => {
      cacheMap.set(key, false);
      return false;
    })
    .finally(() => {
      if (pendingMap.get(key) === req) {
        pendingMap.delete(key);
      }
    });
  pendingMap.set(key, req);
  return req;
}

export function useWorkOwner(): WorkOwnerStamp {
  const { dataOwnerId, dataOwnerGeneration } = useAuth();
  return { dataOwnerId, ownerGeneration: dataOwnerGeneration };
}
export function sameWorkOwner(a: WorkOwnerStamp, b: WorkOwnerStamp): boolean {
  return a.dataOwnerId === b.dataOwnerId && a.ownerGeneration === b.ownerGeneration;
}
export function useWorkAvailability(): boolean | null {
  const owner = useWorkOwner();
  // Key cache & effect deps by the root `window.electronAPI` object (not `.workManagement`),
  // because proxy-based harnesses (e.g. ui:check) wrap nested namespaces per property read.
  const root = window.electronAPI;
  const hasApi = Boolean(root?.workManagement);
  const [available, setAvailable] = useState<boolean | null>(() => {
    if (!root || !hasApi) return false;
    return getCachedAvailability(root, owner) ?? null;
  });
  useEffect(() => {
    let live = true;
    const currentRoot = window.electronAPI;
    if (!currentRoot?.workManagement) {
      setAvailable(false);
      return undefined;
    }
    const cached = getCachedAvailability(currentRoot, owner);
    setAvailable(cached ?? null);
    const refresh = (force = false) => {
      void fetchWorkAvailability(currentRoot, owner, force).then(value => {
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
  }, [root, hasApi, owner.dataOwnerId, owner.ownerGeneration]);
  return available;
}
export function useWorkAvailable(): boolean { return useWorkAvailability() === true; }
export async function requestWork(request: WorkManagementRequest, owner: WorkOwnerStamp): Promise<WorkManagementResponse> {
  return window.electronAPI.workManagement.execute(request, owner);
}
