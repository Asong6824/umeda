import { isVaultPath } from '@cindy/device-link';
import { EDIT_MAX_BYTES } from '../documents';
import { BOOKSHELF_PATH } from '../library/paths';

export { BOOKSHELF_PATH };
export interface ShelfTab { id: string; name: string; updatedAt: number; deleted: boolean }
export interface ShelfMembership { tabId: string; path: string; documentId?: string; included: boolean; updatedAt: number }
export interface ShelfState { version: 1; tabs: ShelfTab[]; memberships: ShelfMembership[]; [key: string]: unknown }
export interface BookshelfClassification {
  tabs: Array<ShelfTab & { vaultId: string }>;
  memberships: Record<string, string[]>;
  unavailableVaultIds: string[];
}
export type ShelfEdit =
  | { action: 'create'; id: string; name: string; vaultId?: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'delete'; id: string }
  | { action: 'classify'; bookId: string; add: string[]; remove: string[] };
export const validTabId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
export function tabName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('INVALID_BOOKSHELF_TAB');
  return value.trim();
}
export const emptyShelf = (): ShelfState => ({ version: 1, tabs: [], memberships: [] });
export const membershipKey = (item: ShelfMembership) => JSON.stringify([item.documentId ?? `path:${item.path}`, item.tabId]);
const validStamp = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0;
export function parseShelf(text: string): ShelfState {
  const state = JSON.parse(text) as ShelfState;
  if (!state || state.version !== 1 || !Array.isArray(state.tabs) || !Array.isArray(state.memberships)
    || new TextEncoder().encode(text).length > EDIT_MAX_BYTES
    || state.tabs.some(tab => !tab || !validTabId(tab.id) || tabName(tab.name) !== tab.name || !validStamp(tab.updatedAt) || typeof tab.deleted !== 'boolean')
    || state.memberships.some(item => !item || !validTabId(item.tabId) || !isVaultPath(item.path) || !validStamp(item.updatedAt)
      || typeof item.included !== 'boolean' || (item.documentId !== undefined && (typeof item.documentId !== 'string' || !item.documentId || item.documentId.length > 256)))
    || new Set(state.tabs.map(tab => tab.id)).size !== state.tabs.length
    || new Set(state.memberships.map(membershipKey)).size !== state.memberships.length) throw new Error('INVALID_BOOKSHELF_STATE');
  return state;
}
/** Per-record merge, like reading marks. Tombstones preserve explicit removals. */
export function newer<T extends { updatedAt: number }>(a: T, b: T): T {
  return a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && JSON.stringify(a) >= JSON.stringify(b)) ? a : b;
}
export function mergeShelfStates(local: string, remote: string): string | null {
  try {
    const a = parseShelf(local), b = parseShelf(remote);
    const tabs = new Map(a.tabs.map(tab => [tab.id, tab]));
    for (const tab of b.tabs) tabs.set(tab.id, tabs.has(tab.id) ? newer(tabs.get(tab.id)!, tab) : tab);
    const memberships = new Map(a.memberships.map(item => [membershipKey(item), item]));
    for (const item of b.memberships) {
      const key = membershipKey(item); memberships.set(key, memberships.has(key) ? newer(memberships.get(key)!, item) : item);
    }
    const result = JSON.stringify({ ...b, ...a, version: 1, tabs: [...tabs.values()], memberships: [...memberships.values()] });
    parseShelf(result); return result;
  } catch { return null; }
}
