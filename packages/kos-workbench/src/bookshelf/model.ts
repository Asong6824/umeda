import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { displayTitle } from '../documents';
import { metadataOf } from '../cards/model';
import { clampReaderProgress } from '../reader/model';
import { restoreReaderContext } from '../reader/identity';

export interface ShelfBook { id: string; vaultId: string; vaultName: string; file: VaultSummary; title: string; author: string; format: 'pdf' | 'epub' }
export function bookshelfBooks(store: LibraryModel): ShelfBook[] {
  return store.getSnapshot().catalog.vaults.flatMap(vault => store.files(vault.id).flatMap(file => {
    const format = /\.(pdf|epub)$/i.exec(file.path)?.[1].toLowerCase() as ShelfBook['format'] | undefined;
    if (!format || file.deleted) return [];
    const meta = metadataOf(file), value = meta.author ?? meta.authors;
    const author = typeof value === 'string' ? value : Array.isArray(value) ? value.filter(item => typeof item === 'string').join(' · ') : '';
    return [{ id: `${vault.id}:${file.documentId ?? file.path}`, vaultId: vault.id, vaultName: vault.name,
      file, format, title: displayTitle(file), author }];
  })).sort((a, b) => b.file.modifiedAt - a.file.modifiedAt || a.title.localeCompare(b.title));
}
/** Reading records, never book bodies. Existing aliases and merge rules remain the authority. */
export async function bookshelfReading(store: LibraryModel, book: ShelfBook) {
  const { record } = await restoreReaderContext(store, book.vaultId, book.file, store.files(book.vaultId), { drafts: false });
  return { progress: record?.documentHash === book.file.hash ? clampReaderProgress(record?.progress?.progress) : null,
    started: !!record?.progress, annotations: record?.annotations.length ?? 0,
    updatedAt: record?.progress?.updatedAt ?? '' };
}
