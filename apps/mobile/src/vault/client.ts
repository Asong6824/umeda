import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { isSystemVaultId, VaultClient, type VaultFile, type VaultInfo } from '@umeda/device-link';
import { getPersonalRelaySecret, personalRelaySecretHeaders } from '@/device-link/personalRelaySecret';
import { getActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { getMobileAuthOwner, isMobileAuthOwnerCurrent } from '@/auth/authOwnerGeneration';
import { vaultStorageScope } from './scope';

export interface VaultCatalog { vaults: VaultInfo[]; files: Record<string, VaultFile[]>; cursors?: Record<string, number>; updatedAt: number }
const digest = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
/** Inline text preview ceiling; anything larger is read from its URI instead of the JS heap. */
const TEXT_PREVIEW_BYTES = 512 * 1024;

/** A route-scoped offline reader. No Agent or Mac connection is required. */
export function createMobileVaultReader() {
  const route = getActiveSelfHostedRelay(), owner = getMobileAuthOwner();
  if (!route || route.authMode !== 'none') throw new Error('VAULT_ROUTE_UNAVAILABLE');
  const scope = vaultStorageScope(owner.accountKey, route);
  const key = `umeda.vault.catalog.v1.${scope}`;
  const vaultFetch: typeof fetch | undefined = getPersonalRelaySecret()
    ? (input, init) => {
        const headers = new Headers(init?.headers);
        for (const [k, v] of Object.entries(personalRelaySecretHeaders())) headers.set(k, v);
        return fetch(input, { ...init, headers });
      }
    : undefined;
  const client = new VaultClient(route.baseUrl, vaultFetch, digest);
  const guard = () => {
    const active = getActiveSelfHostedRelay();
    if (!isMobileAuthOwnerCurrent(owner) || active?.baseUrl !== route.baseUrl || active.relayId !== route.relayId) throw new Error('VAULT_ROUTE_CHANGED');
  };
  const cached = async (): Promise<VaultCatalog> => {
    guard(); const raw = await AsyncStorage.getItem(key); guard();
    if (raw) try {
      const catalog = JSON.parse(raw) as VaultCatalog;
      if (Array.isArray(catalog.vaults) && catalog.files && typeof catalog.files === 'object') return catalog;
    } catch { /* Rebuild disposable metadata cache; downloaded files remain untouched. */ }
    return { vaults: [], files: {}, updatedAt: 0 };
  };
  return {
    cached,
    async refresh(): Promise<VaultCatalog> {
      guard();
      const previous = await cached();
      const vaults = (await client.list()).filter(vault => !isSystemVaultId(vault.id)); guard();
      const files: Record<string, VaultFile[]> = Object.create(null);
      const cursors: Record<string, number> = Object.create(null);
      // Incremental metadata only; document bytes and attachments are fetched on demand.
      for (const vault of vaults) {
        let cursor = previous.cursors && Object.hasOwn(previous.cursors, vault.id) ? previous.cursors[vault.id] : 0, more: boolean;
        const entries = new Map((Object.hasOwn(previous.files, vault.id) ? previous.files[vault.id] : []).map(file => [file.path, file]));
        do {
          const page = await client.changes(vault.id, cursor); guard();
          if (page.more && page.cursor <= cursor) throw new Error('INVALID_VAULT_CURSOR');
          for (const file of page.files) {
            if (file.deleted) entries.delete(file.path); else entries.set(file.path, file);
          }
          cursor = page.cursor; more = page.more;
        } while (more);
        files[vault.id] = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
        cursors[vault.id] = cursor;
      }
      const catalog = { vaults, files, cursors, updatedAt: Date.now() };
      guard(); await AsyncStorage.setItem(key, JSON.stringify(catalog)); guard();
      return catalog;
    },
    /**
     * Streams one revision to the app's document directory and verifies it natively, so a
     * 200 MB book never lands in the JS heap. Bytes are only materialized for the small
     * text files the viewer previews inline; everything else is used through its URI.
     */
    async read(id: string, entry: VaultFile): Promise<{ bytes?: Uint8Array; uri: string }> {
      guard();
      if (!/^[a-f0-9]{64}$/.test(entry.hash ?? '')) throw new Error('INVALID_VAULT_HASH');
      const directory = new Directory(Paths.document, 'umeda-vault', scope);
      directory.create({ intermediates: true, idempotent: true });
      const extension = /\.([a-z0-9]{1,10})$/i.exec(entry.path)?.[1] ?? 'bin';
      const file = new File(directory, `${entry.hash}.${extension}`);
      const preview = async (source: File) => (entry.size <= TEXT_PREVIEW_BYTES && /\.(md|txt|json|ya?ml|csv)$/i.test(entry.path)
        ? { bytes: await source.bytes() } : {});
      if (file.exists) {
        if (file.size === entry.size && await file.digest('SHA-256') === entry.hash) {
          guard();
          return { uri: file.uri, ...(await preview(file)) };
        }
        file.delete();
      }
      const temporary = new File(directory, `${entry.hash}.${extension}.part`);
      try {
        await File.downloadFileAsync(client.fileUrl(id, entry.path, entry.revision), temporary, { idempotent: true });
        guard();
        if (temporary.size !== entry.size || await temporary.digest('SHA-256') !== entry.hash) throw new Error('VAULT_HASH_MISMATCH');
        await temporary.move(file, { overwrite: true });
      } catch (error) {
        if (temporary.exists) temporary.delete();
        throw error;
      }
      guard();
      return { uri: file.uri, ...(await preview(file)) };
    },
  };
}
