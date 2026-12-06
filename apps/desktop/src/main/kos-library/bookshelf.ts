import type { BookshelfRequest } from '@cindy/mcps';
import type { LibraryService } from '@cindy/kos-workbench/library/service';
import { bookshelfBooks } from '@cindy/kos-workbench/bookshelf';

/** Agent and renderer share one App-owned service. This adapter never opens another database. */
export async function executeBookshelfRequest(service: LibraryService, request: BookshelfRequest): Promise<Record<string, unknown>> {
  try { return await execute(service, request); }
  catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (/^(?:INVALID_BOOKSHELF_|BOOKSHELF_(?:TAB_|BOOK_|STATE_|LIBRARY_))/.test(code)) return { ok: false, errorCode: code, hint: '请先查询最新书籍和分类，再核对名称、ID 与操作范围。现有书籍未改写。' };
    throw error;
  }
}
async function execute(service: LibraryService, request: BookshelfRequest): Promise<Record<string, unknown>> {
  await service.ready();
  let classification;
  if (request.operation === 'tab') {
    classification = await service.editBookshelf(request.action === 'delete'
      ? { action: 'delete', id: request.tab_id }
      : request.action === 'rename' ? { action: 'rename', id: request.tab_id, name: request.name! }
        : { action: 'create', id: request.tab_id, name: request.name!, ...(request.vault_id ? { vaultId: request.vault_id } : {}) });
  } else if (request.operation === 'classify') classification = await service.editBookshelf({ action: 'classify', bookId: request.book_id, add: request.add_tab_ids ?? [], remove: request.remove_tab_ids ?? [] });
  else classification = await service.readBookshelf();
  const scope = { scope: 'host_library_catalog', freshness: 'cached_catalog_not_cloud_verified', partial: classification.unavailableVaultIds.length > 0 || service.getSnapshot().loading, catalog_ready: !service.getSnapshot().loading, unavailable_vault_ids: classification.unavailableVaultIds };
  if (request.operation === 'tab' || request.operation === 'classify') return { ...scope, status: 'local_saved', sync_status: 'not_confirmed' };
  const limit = Math.min(request.limit ?? 40, 100);
  if (request.operation === 'tabs') {
    const rows = classification.tabs.filter(tab => !request.after_tab_id || tab.id > request.after_tab_id).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const tabs = rows.slice(0, limit).map(tab => ({ tab_id: tab.id, name: tab.name, storage_vault_id: tab.vaultId }));
    return { ...scope, tabs, next_after_tab_id: rows.length > tabs.length ? tabs.at(-1)?.tab_id : null };
  }
  if (request.tab_id && request.unclassified) throw new Error('INVALID_BOOKSHELF_FILTER');
  if (request.tab_id && !classification.tabs.some(tab => tab.id === request.tab_id)) throw new Error('BOOKSHELF_TAB_NOT_FOUND');
  if (request.vault_id && !service.getSnapshot().catalog.vaults.some(vault => vault.id === request.vault_id)) throw new Error('BOOKSHELF_LIBRARY_UNAVAILABLE');
  const query = request.query?.toLocaleLowerCase();
  const rows = bookshelfBooks(service).filter(book => {
    if (classification.unavailableVaultIds.includes(book.vaultId) && (request.tab_id || request.unclassified)) return false;
    const tabs = classification.memberships[book.id] ?? [];
    return (!request.after_book_id || book.id > request.after_book_id) && (!request.vault_id || book.vaultId === request.vault_id)
      && (!request.tab_id || tabs.includes(request.tab_id)) && (!request.unclassified || !tabs.length)
      && (!query || `${book.title} ${book.author} ${book.file.path}`.toLocaleLowerCase().includes(query));
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const books: Array<Record<string, unknown>> = []; let bytes = 0;
  for (const book of rows) {
    const row = { book_id: book.id, title: book.title, author: book.author || null, format: book.format,
      source: { vault_id: book.vaultId, path: book.file.path, document_id: book.file.documentId ?? null, hash: book.file.hash },
      category_status: classification.unavailableVaultIds.includes(book.vaultId) ? 'unavailable' : 'known',
      tab_ids: classification.memberships[book.id] ?? [] };
    const size = new TextEncoder().encode(JSON.stringify(row)).length;
    if (books.length && (books.length === limit || bytes + size > 64000)) break;
    books.push(row); bytes += size;
  }
  return { ...scope, coverage: 'book_titles_authors_paths_and_categories_not_full_text', books,
    next_after_book_id: rows.length > books.length ? books.at(-1)?.book_id : null };
}
