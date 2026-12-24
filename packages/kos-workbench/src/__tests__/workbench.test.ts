/**
 * Production: WorkbenchStore + CloudVault, YAML document edits and reading-state merge.
 * Gap: earlier relay tests cover bytes, not persisted human drafts or semantic note conflicts.
 * Rule: protocol compatibility and local storage; no accepted edit may disappear on reconnect.
 * Minimal inputs: one offline edit, competing edits, or deletion of one highlight. Tier: unit.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { fixture } from '../../scripts/fixture';
import { createHost, type WorkbenchHost } from '../host';
import { WorkbenchStore } from '../store';
import { patchMarkdown, parseMetadata, splitMarkdown, indexedObjects } from '../documents';
import { currentActionTasks } from '../core/dashboard';
import { mergeReadingStates, type ReadingState } from '../reader/state';
import { LibraryService, type WorkbenchSnapshot } from '../library/service';
import { LibraryClient } from '../library/client';
import { dispatchLibrary } from '../library/rpc';
import { readerIdentity, restoreReaderContext } from '../reader/identity';
import { resolveReference } from '../documents';
import { CardRepository } from '../cards/repository';
import { cardRef, cardsFromFiles, resolveCard, needsReview, parseWhiteboard, parseCanvas, serializeCanvas, isWhiteboard, type Placement } from '../cards/model';
import { alignPlacements, computeSnapGuides, patchEdgeStyle, patchNodeStyle, readEdgeStyle, readNodeStyle, reorderPlacement } from '../ui/whiteboardStyle';
import { WhiteboardEngine } from '../whiteboard/engine/engine';
import { computeSnapAndDistanceGuides } from '../whiteboard/engine/align';
import { hitTestRoutedEdge, routeEdge } from '../whiteboard/engine/routing';
import { computePopoverPlacement } from '../whiteboard/ui/FloatingToolbar';
import { searchBoardElements } from '../whiteboard/ui/CanvasSearch';
import { movePlacements, selectedCards } from '../cards/geometry';
import { prepareCardAiAction, prepareReadingAiAction, validCardAiRequest } from '../cards/actions';
import { bookshelfBooks, bookshelfReading } from '../bookshelf/model';
import { BOOKSHELF_PATH, parseShelf } from '../bookshelf/state';
import { stampAgentCard } from '../cards/provenance';
import { appendResourceEntry, parseResourceEntries } from '../cards/resourceNote';
import { mentionLink } from '../cards/links';
import { createGraphSimulation, nodeCollideRadius, nodeVisualRadius, selectVisibleLabels } from '../cards/graphLayout';
import { collectHighlights } from '../cards/highlights';
import { scopeWorkbenchCss } from '../ui/scopeCss';
import { dashboardActivityWeeks, dashboardKnowledge, dashboardWorkRows, parseDashboardWorkActivity, parseDashboardWorkActivityRead, parseDashboardWorkRead, type DashboardWorkActivityEntry } from '../dashboard/model';
import { DASHBOARD_CARD_IDS, DEFAULT_BENTO_LAYOUT, migratePulseCardLayout, normalizeBentoLayout } from '../core/bento-layout';
import { dashboardWorkSource } from '../dashboard/work';
import { loadReaders } from '../reader/load';
import { WEB_CLIP_PREFIX, webClipFromClipboard, webClipFromShare, type WebClipResult } from '../library/webClip';
import { planLegacyConvergence } from '../library/legacyConvergence';

// Unit: public lazy loader. Gap: service tests never load the reader bundle.
// Minimal failure: native rejection / script executes without exposing Readers.
// A second open must load again, not reuse a permanently rejected Promise.
it('retries native and script reader resource failures without keeping a rejected loader', async () => {
  const runtime = {} as NonNullable<Window['UmedaReaders']>;
  let attempts = 0;
  const browser: { UmedaReaders?: typeof runtime; UmedaReadersLoader?: () => Promise<typeof runtime> } = {};
  browser.UmedaReadersLoader = async () => { attempts += 1; throw new Error('OFFLINE'); };
  vi.stubGlobal('window', browser);
  vi.stubGlobal('document', { getElementById: () => null, createElement: () => ({ remove() {}, onload: () => {} }), head: { append(script: { onload(): void }) {
    if (++attempts > 2) browser.UmedaReaders = runtime;
    script.onload();
  } } });
  try {
    await expect(loadReaders()).rejects.toThrow();
    delete browser.UmedaReadersLoader;
    await expect(loadReaders()).rejects.toThrow('READER_NOT_AVAILABLE');
    expect(await loadReaders()).toBe(runtime); expect(attempts).toBe(3);
  } finally { vi.unstubAllGlobals(); }
});

// Unit / umeda-client-architecture §服务与桥接契约: retiring the plugin transport
// must leave Mobile replies correlated and preserve host error status. Existing
// tests inject WorkbenchHost and never exercise createHost. Minimal inputs: two
// pending calls with reversed replies, then one rejected reply; no DOM or network.
describe('embedded KOS host', () => {
  it('routes Mobile replies by request ID and preserves host errors', async () => {
    const messages: Array<{ id: string; operation: string; payload?: unknown }> = [];
    const embeddedWindow = {
      ReactNativeWebView: { postMessage: (value: string) => { messages.push(JSON.parse(value)); } },
      umedaWorkbenchReply: undefined as Window['umedaWorkbenchReply'],
    };
    vi.stubGlobal('window', embeddedWindow);
    try {
      const host = createHost();
      const first = host.call('library', { command: 'ready' });
      const second = host.call('library', { command: 'snapshot' });
      expect(messages.map(message => message.payload)).toEqual([{ command: 'ready' }, { command: 'snapshot' }]);
      embeddedWindow.umedaWorkbenchReply!({ id: messages[1].id, result: 'snapshot' });
      embeddedWindow.umedaWorkbenchReply!({ id: messages[0].id, result: 'ready' });
      expect(await Promise.all([first, second])).toEqual(['ready', 'snapshot']);
      const failure = expect(host.call('library', { command: 'refresh' })).rejects.toMatchObject({ message: 'OFFLINE', status: 503 });
      const reply = { id: messages[2].id, error: 'OFFLINE', status: 503 };
      embeddedWindow.umedaWorkbenchReply!(reply);
      await failure;
    } finally { vi.unstubAllGlobals(); }
  });

  // Same contract: an explicit QA host works without a native bridge, but an
  // unhosted page must not start a plugin channel or page-owned persistence.
  it('uses the injected QA host and rejects an unhosted page', async () => {
    const preview: WorkbenchHost = { async call<T>() { return 'preview' as T; } };
    vi.stubGlobal('window', { __UMEDA_PREVIEW_HOST__: preview });
    try {
      expect(await createHost().call('library')).toBe('preview');
      vi.stubGlobal('window', {});
      expect(() => createHost()).toThrow('KOS_HOST_UNAVAILABLE');
    } finally { vi.unstubAllGlobals(); }
  });
});

describe('portable KOS workbench', () => {
  // Unit / durable local capture: neither existing file nor bookshelf tests cover
  // a mobile URL upgraded by a browser clip. Use the real RPC, outbox and replica.
  it('persists shared webpages offline, then enriches an X post without replacing owner notes', async () => {
    const data = fixture(); await data.initialize();
    const service = new LibraryService(data.host); await service.initialize(); data.setOffline(true);
    const shared = webClipFromShare([{ shareType: 'url', value: 'https://twitter.com/owner/status/42?s=20' }]);
    const saved = (await dispatchLibrary(service, { command: 'saveWebClip', args: { clip: shared } }) as { result: WebClipResult }).result;
    expect(saved).toMatchObject({ vaultId: 'notes', kind: 'link', outcome: 'saved' });
    expect(saved.path).toMatch(/^materials\/web-/);
    await service.refresh(); service.dispose();
    const reopened = new LibraryService(data.host); await reopened.ready();
    const local = reopened.files('notes').find(file => file.path === saved.path)!;
    const original = await reopened.readText('notes', local);
    await reopened.saveText('notes', local.path, patchMarkdown(original, { title: '我的标题' }, '这是我的备注。'), local.revision);
    const published = webClipFromClipboard(WEB_CLIP_PREFIX + JSON.stringify({ url: 'https://x.com/i/web/status/42?utm_source=feed',
      title: 'Another title', author: '@owner', kind: 'text', text: '原帖正文\n\n![unsafe](https://example.org/image)\n<iframe>ignored</iframe>' }));
    expect(await reopened.saveWebClip(published)).toMatchObject({ path: local.path, outcome: 'enriched', kind: 'text' });
    // The same-rank, previously text-only note gets in-place figures once.
    const image = { url: 'https://pbs.twimg.com/media/fixture?format=jpg&name=large', alt: '原帖图', at: '原帖正文'.length };
    const illustrated = { ...published, images: [image, { ...image, url: 'https://example.org/a?sign=mock' }, { ...image, url: 'https://127.0.0.1/a' }] };
    expect(await reopened.saveWebClip(illustrated)).toMatchObject({ path: local.path, outcome: 'enriched', kind: 'text' });
    expect(await reopened.saveWebClip(illustrated)).toMatchObject({ path: local.path, outcome: 'existing', kind: 'text' });
    expect(await reopened.saveWebClip(shared)).toMatchObject({ path: local.path, outcome: 'existing', kind: 'text' });
    expect(reopened.files('notes')).toHaveLength(1);
    data.setOffline(false); await reopened.refresh();
    const otherCache = new Map<string, unknown>();
    const replica = new LibraryService({ async call<T>(operation: string, raw?: unknown) {
      const args = raw as { key: string; value: unknown };
      if (operation === 'get') return otherCache.get(args.key) as T;
      if (operation === 'set') { otherCache.set(args.key, args.value); return undefined as T; }
      if (operation === 'remove') { otherCache.delete(args.key); return undefined as T; }
      return data.host.call<T>(operation, raw);
    } });
    await replica.initialize();
    const [file] = replica.files('notes'); expect(file.path).toBe(local.path);
    const text = splitMarkdown(await replica.readText('notes', file));
    expect(parseMetadata(text.frontmatter)).toMatchObject({ title: '我的标题', source_url: 'https://twitter.com/owner/status/42', clip_kind: 'text', author: '@owner' });
    expect(text.body).toContain('这是我的备注。'); expect(text.body).toContain('原帖正文');
    expect(text.body).toContain('原帖正文\n\n![原帖图](<' + image.url + '>)');
    expect(text.body.split(image.url)).toHaveLength(2);
    expect(text.body).not.toMatch(/sign=mock|127\.0\.0\.1/);
    expect(text.body).toContain(String.raw`\!\[unsafe\]\(`);
    expect(text.body).not.toContain('<iframe>');
    replica.dispose(); reopened.dispose();
  });

  // Unit / KOS convergence: saveWebClip must enrich a pre-merge inbox file in
  // place. The offline capture test only covers files written by the new layout.
  it('enriches a canonical legacy inbox clip without creating a new card', async () => {
    const url = 'https://example.org/old-article';
    const cardId = 'web-' + createHash('sha256').update(url).digest('hex');
    const path = '10_收件箱/' + cardId + '.md';
    const data = fixture(); await data.initialize();
    await data.seed(path, patchMarkdown('', { type: 'source', card_id: cardId, title: '原来的标题', source_url: url, clip_kind: 'link' }, '我的备注'));
    const service = new LibraryService(data.host); await service.initialize();
    try {
      await service.readText('notes', service.files('notes')[0]);
      data.setOffline(true);
      expect(await service.saveWebClip({ url, kind: 'text', text: '补充的正文' })).toMatchObject({ path, outcome: 'enriched' });
      const files = service.files('notes'); expect(files.map(file => file.path)).toEqual([path]);
      const saved = splitMarkdown(await service.readText('notes', files[0]));
      expect(parseMetadata(saved.frontmatter)).toMatchObject({ title: '原来的标题', clip_kind: 'text' });
      expect(saved.body).toContain('我的备注'); expect(saved.body).toContain('补充的正文');
    } finally { service.dispose(); }
  });

  // Unit / input boundary: Safari sends one flattened text value, and invalid
  // URLs must not reach the durable queue. One share and one credentialed URL.
  it('retains Safari paragraphs and rejects unsafe URLs at the persistence boundary', async () => {
    expect(webClipFromShare([{ shareType: 'text', value: '页面标题\n\nhttps://example.org/article\n\n首段\n\n第二段' }]))
      .toMatchObject({ title: '页面标题', url: 'https://example.org/article', kind: 'excerpt', text: '首段\n\n第二段' });
    expect(webClipFromShare([{ shareType: 'text', value: 'https://example.org/a https://example.org/b' }])).toBeNull();
    const data = fixture(); await data.initialize(); const service = new LibraryService(data.host); await service.initialize();
    for (const url of ['javascript:alert(1)', 'https://user:pass@example.org', 'https://example.org/a?access_token=secret', 'https://example.org/a and text']) {
      await expect(service.saveWebClip({ url, kind: 'link' })).rejects.toThrow('INVALID_WEB_CLIP');
    }
    expect(service.getSnapshot().pending).toEqual([]); service.dispose();
  });
  // Unit / multi-category bookshelf: production client/service, not a second notes
  // store. Gap: old shelf tests only filter formats. Two tabs and one unpinned book
  // must survive offline restart, preserve the original, and follow a real move.
  it('persists multiple content categories offline, preserves books and follows document identity', async () => {
    const data = fixture(); await data.initialize(); await data.seed('book.pdf', new Uint8Array([1, 2, 3]));
    const service = new LibraryService(data.host); await service.initialize();
    const book = bookshelfBooks(service)[0], hash = book.file.hash;
    const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) { return await dispatchLibrary(service, input) as T; } }, () => () => {});
    await client.ready(); data.setOffline(true);
    await client.editBookshelf({ action: 'create', id: 'ai', name: 'AI' });
    await client.editBookshelf({ action: 'create', id: 'papers', name: '论文' });
    await client.editBookshelf({ action: 'classify', bookId: book.id, add: ['ai', 'papers'], remove: [] });
    expect((await client.readBookshelf()).memberships[book.id].sort()).toEqual(['ai', 'papers']);
    await expect(client.editBookshelf({ action: 'create', id: 'duplicate', name: 'ai' })).rejects.toThrow('BOOKSHELF_TAB_EXISTS');
    await service.refresh(); client.dispose(); service.dispose();
    const reopened = new LibraryService(data.host); await reopened.ready();
    expect((await reopened.readBookshelf()).memberships[book.id].sort()).toEqual(['ai', 'papers']);
    await reopened.editBookshelf({ action: 'rename', id: 'papers', name: '研究论文' });
    await reopened.editBookshelf({ action: 'delete', id: 'ai' });
    expect((await reopened.readBookshelf()).memberships[book.id]).toEqual(['papers']);
    expect(bookshelfBooks(reopened)[0].file.hash).toBe(hash);
    expect(reopened.getSnapshot().downloads).toEqual([]);
    data.setOffline(false); await reopened.refresh();
    const current = reopened.files('notes').find(file => file.path === book.file.path)!;
    await reopened.move('notes', current.path, 'renamed.pdf', current.revision); await reopened.refresh();
    const moved = bookshelfBooks(reopened)[0];
    expect(moved.id).toBe(book.id); expect(moved.file.hash).toBe(hash);
    expect((await reopened.readBookshelf()).memberships[moved.id]).toEqual(['papers']);
    expect(reopened.getSnapshot().pending).toEqual([]); reopened.dispose();
  });
  // Unit / original file protocol: a remote classification and an offline local
  // classification must merge via the existing queue; corrupted metadata remains
  // untouched and yields explicit partial coverage. Minimal input: two book edges.
  it('merges concurrent classifications and refuses to replace unsupported metadata', async () => {
    const data = fixture(); await data.initialize(); await data.seed('a.pdf', new Uint8Array([1])); await data.seed('b.epub', new Uint8Array([2]));
    const service = new LibraryService(data.host); await service.initialize();
    await service.editBookshelf({ action: 'create', id: 'research', name: 'Research' }); await service.refresh();
    const books = bookshelfBooks(service), a = books.find(book => book.file.path === 'a.pdf')!, b = books.find(book => book.file.path === 'b.epub')!;
    const file = service.files('notes').find(file => file.path === BOOKSHELF_PATH)!;
    const remote = parseShelf(await service.readText('notes', file));
    data.setOffline(true); await service.editBookshelf({ action: 'classify', bookId: a.id, add: ['research'], remove: [] }); await service.refresh();
    remote.memberships.push({ tabId: 'research', path: b.file.path, documentId: b.file.documentId, included: true, updatedAt: Date.now() + 10 });
    await data.seed(BOOKSHELF_PATH, JSON.stringify(remote), file.revision);
    data.setOffline(false); await service.refresh();
    expect((await service.readBookshelf()).memberships).toMatchObject({ [a.id]: ['research'], [b.id]: ['research'] });
    expect(service.getSnapshot().conflicts).toEqual([]);
    const accepted = service.files('notes').find(file => file.path === BOOKSHELF_PATH)!;
    await data.seed(BOOKSHELF_PATH, '{"version":2,"unknown":"preserve"}', accepted.revision); await service.refresh();
    expect((await service.readBookshelf()).unavailableVaultIds).toEqual(['notes']);
    await expect(service.editBookshelf({ action: 'create', id: 'new', name: 'New' })).rejects.toThrow('BOOKSHELF_STATE_UNAVAILABLE');
    expect(await service.readText('notes', service.files('notes').find(file => file.path === BOOKSHELF_PATH)!)).toBe('{"version":2,"unknown":"preserve"}');
    service.dispose();
  });
  // Unit / existing multi-vault projection: shared Tab IDs must not become two
  // unrelated categories when a book belongs to another vault. One copied Tab,
  // then a rename/removal, distinguishes definition stamps and tombstones.
  it('keeps one content tab across libraries and does not revive it from an older copy', async () => {
    const data = fixture(); await data.initialize(); await data.seed('one.pdf', new Uint8Array([1]));
    await data.callHttp('/api/vaults/other', 'PUT', JSON.stringify({ name: 'Other' }), { 'content-type': 'application/json' });
    await data.callHttp('/api/vaults/other/file?path=two.epub', 'PUT', 'original', { 'x-vault-base-revision': '0' });
    const service = new LibraryService(data.host); await service.initialize();
    await service.editBookshelf({ action: 'create', id: 'shared', name: 'Shared category', vaultId: 'notes' });
    for (const book of bookshelfBooks(service)) await service.editBookshelf({ action: 'classify', bookId: book.id, add: ['shared'], remove: [] });
    await service.editBookshelf({ action: 'rename', id: 'shared', name: 'Renamed category' });
    const before = await service.readBookshelf(); expect(before.tabs.map(tab => tab.name)).toEqual(['Renamed category']);
    expect(Object.values(before.memberships)).toEqual([['shared'], ['shared']]);
    await service.editBookshelf({ action: 'delete', id: 'shared' }); await service.refresh();
    const after = await service.readBookshelf(); expect(after.tabs).toEqual([]); expect(Object.values(after.memberships)).toEqual([[], []]);
    await expect(service.editBookshelf({ action: 'create', id: 'shared', name: 'Reused ID' })).rejects.toThrow('BOOKSHELF_TAB_REMOVED');
    expect(bookshelfBooks(service)).toHaveLength(2); service.dispose();
  });
  // Unit / bookshelf local covers: an ordinary reading cache is not an offline pin.
  // Existing attachment tests allow downloading missing chunks. One unpinned book,
  // one missing/corrupt chunk and a cancelled view protect the local-only bridge.
  it('reads unpinned cover bytes locally without downloading or changing stored content', async () => {
    const data = fixture(); await data.initialize();
    const bytes = Uint8Array.from({ length: 262_149 }, (_, i) => i % 251);
    await data.seed('book.pdf', bytes);
    const service = new LibraryService(data.host); await service.initialize();
    const book = service.files('notes')[0];
    await service.readBytes('notes', book);
    const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) {
      return await dispatchLibrary(service, input) as T;
    } }, () => () => {});
    await client.ready();
    const calls = vi.spyOn(data.host, 'call');
    const saved = new Map(data.local);
    expect(await client.readBytes('notes', book, () => true, { localOnly: true })).toEqual(bytes);
    expect(service.getSnapshot().downloads).toEqual([]);
    expect(data.local).toEqual(saved);
    await expect(client.readBytes('notes', book, () => false, { localOnly: true })).rejects.toMatchObject({ name: 'AbortError' });
    const key = `fixture:binary:${book.hash}:262144`;
    data.local.delete(key);
    expect(await client.readBytes('notes', book, () => true, { localOnly: true }).then(() => 'unexpected-download', error => error.message)).toBe('LIBRARY_CONTENT_NOT_LOCAL');
    data.local.set(key, JSON.stringify(btoa('wrong')));
    const corrupt = new Map(data.local);
    await expect(service.readBytes('notes', book, () => true, { localOnly: true })).rejects.toThrow();
    expect(data.local).toEqual(corrupt);
    expect(calls.mock.calls.some(([operation]) => operation === 'http' || operation === 'set' || operation === 'remove')).toBe(false);
    const legacyCommands: string[] = [];
    const legacy = new LibraryClient({ async call<T>(_operation: string, input?: unknown) {
      const command = (input as { command: string }).command;
      if (command === 'ready') return service.getSnapshot() as T;
      legacyCommands.push(command); throw new Error('INVALID_LIBRARY_COMMAND');
    } }, () => () => {});
    await expect(legacy.readBytes('notes', book, () => true, { localOnly: true })).rejects.toThrow('INVALID_LIBRARY_COMMAND');
    expect(legacyCommands).toEqual(['readLocalBinaryPart']); // Never retry the older downloading command.
    legacy.dispose();
    calls.mockRestore(); client.dispose(); service.dispose();
  });
  // Unit / umeda-bookshelf: a shelf must list books from the existing catalog without
  // reading attachments; old card tests do not cover format, trash or reading identity.
  // Minimal input: one PDF, one EPUB, one text note, and a renamed book's old record.
  it('lists only live books and restores reading across aliases without downloading books', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('books/a.PDF', new Uint8Array([1, 2]));
    await data.seed('books/b.epub', new Uint8Array([3, 4]));
    await data.seed('cards/note.md', '# Not a book');
    const store = new LibraryService(data.host); await store.initialize();
    const books = bookshelfBooks(store);
    expect(books.map(book => book.format).sort()).toEqual(['epub', 'pdf']);
    const original = books.find(book => book.format === 'pdf')!;
    await store.savePreference(readerIdentity('notes', original.file).recordKey, { version: 1, path: original.file.path, documentHash: original.file.hash,
      annotations: [], deleted: {}, progress: { kind: 'pdf', location: 'pdf:2', progress: .4, updatedAt: '2026-12-06T00:00:00Z' } });
    const moved = { ...original, file: { ...original.file, path: 'books/renamed.pdf', aliases: [original.file.path] } };
    const readBytes = vi.spyOn(store, 'readBytes');
    expect(await bookshelfReading(store, moved)).toMatchObject({ progress: .4, started: true });
    expect(await bookshelfReading(store, { ...moved, file: { ...moved.file, hash: 'new-content' } })).toMatchObject({ progress: null, started: true });
    expect(readBytes).not.toHaveBeenCalled();
    store.getSnapshot().catalog.files.notes.push({ ...original.file, path: 'books/removed.pdf', deleted: true });
    expect(bookshelfBooks(store)).toHaveLength(2);
    store.dispose();
  });
  // Unit / explicit reading context: a user prompt must carry the selected passage,
  // source version and position, never fetch the entire book or revive Source pipelines.
  // Gap: whiteboard actions only accept complete text cards. Empty/oversized selections
  // and one concrete PDF passage distinguish the observable draft contract.
  it('prepares a bounded reading draft with passage provenance and rejects oversized context', () => {
    const file = { path: 'books/a.pdf', documentId: 'book-one', hash: 'book-version', revision: 1, frontmatter: '', excerpt: 'Unselected content', size: 10, modifiedAt: 1, deleted: false };
    const selection = { text: 'Selected evidence', location: 'pdf:3', positionLabel: '第 3 页' };
    const request = prepareReadingAiAction('notes', file, selection, 'My observation', 'reading-one');
    expect(validCardAiRequest(request)).toBe(true);
    expect(request.prompt).toContain('Selected evidence'); expect(request.prompt).toContain('My observation');
    expect(request.prompt).toContain('book-version'); expect(request.prompt).toContain('pdf:3');
    expect(request.prompt).toContain('cards/ai-reading-one.md');
    expect(request.prompt).not.toContain('Unselected content');
    const resourceRequest = prepareReadingAiAction('notes', { ...file, path: 'cards/resource-one.md' }, { ...selection, text: 'AI 撰写 · 第 3 页\nA prior interpretation' }, '', 'reading-note', 'resource-note');
    expect(resourceRequest.prompt).toContain('资料笔记选段');
    expect(resourceRequest.prompt).toContain('AI 撰写');
    expect(resourceRequest.prompt).not.toContain('原文选区：');
    expect(() => prepareReadingAiAction('notes', file, { ...selection, text: '' }, '', 'empty')).toThrow('AI_SELECTION_EMPTY');
    expect(() => prepareReadingAiAction('notes', file, { ...selection, text: 'x'.repeat(32768) }, '', 'large')).toThrow('AI_CONTEXT_TOO_LARGE');
  });
  // Unit / native-dashboard port boundary: current work summaries must not be
  // reconstructed from legacy Vault work files. Earlier library tests never
  // exercise the read-only work adapter. One report and one invalid command suffice.
  it('reads only bounded current work pages and preserves reported progress basis', async () => {
    const requests: unknown[] = [];
    const item = { id: 'goal-one', kind: 'goal', title: 'Real goal', status: 'doing', revision: 2,
      progress: { percent: 35, basis: 'Owner report; not verified' }, description: 'Must not cross the summary bridge' };
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown) {
      requests.push({ operation, payload });
      return { items: [item], next_after: 'cursor-2' } as T;
    } };
    const work = dashboardWorkSource(host, () => () => {}), page = await work.read('goal');
    expect(requests).toEqual([{ operation: 'workRead', payload: { kind: 'goal' } }]);
    expect(page.items[0]).toEqual({ id: 'goal-one', kind: 'goal', title: 'Real goal', status: 'doing', revision: 2, progress: item.progress });
    expect(page.next_after).toBe('cursor-2');
    await expect(work.read('task')).rejects.toThrow('INVALID_DASHBOARD_WORK_PAGE');
    expect(() => parseDashboardWorkRead({ kind: 'task', operation: 'update' })).toThrow('INVALID_DASHBOARD_WORK_READ');
    expect(() => parseDashboardWorkRead({ kind: 'task', after: 'a'.repeat(1025) })).toThrow();
    expect(dashboardWorkRows([page.items[0], { ...page.items[0], id: 'done', status: 'done' }]).unfinished.map(v => v.id)).toEqual(['goal-one']);
  });
  // Unit / native-dashboard trend boundary: the pulse card reads a bounded, validated
  // activity projection — never raw record blobs. Minimal failures: a record whose
  // completions exceed its changes; a window with until < since; a response with
  // extra record data must be stripped to the summary fields.
  it('validates bounded activity reads and strips record payloads to trend facts', () => {
    const entry = { sequence: 3, created_at: 1700000000000, operation: 'update', actor: 'agent', changed_items: 2, created_items: 0,
      completed: 1, cancelled: 0, verification: { reported_passed: 1, reported_failed: 0, not_run: 0, unknown: 0 },
      changes: [{ before: { title: 'private' }, after: { title: 'private' } }], summary: 'record body must not cross' };
    const activity = parseDashboardWorkActivity({ activity: { records: [entry], truncated: false,
      stagnation: [{ id: 'one', kind: 'task', title: 'Stale to-do', status: 'doing', updated_at: 1690000000000 }] } });
    expect(activity.records[0]).not.toHaveProperty('changes');
    expect(activity.records[0]).not.toHaveProperty('summary');
    expect(activity.records[0]).toMatchObject({ operation: 'update', actor: 'agent', completed: 1 });
    expect(activity.stagnation[0].title).toBe('Stale to-do');
    expect(parseDashboardWorkActivityRead({ since: 100, limit: 500 })).toEqual({ since: 100, limit: 500 });
    expect(() => parseDashboardWorkActivityRead({ since: 100, until: 99 })).toThrow('INVALID_DASHBOARD_ACTIVITY_READ');
    expect(() => parseDashboardWorkActivityRead({ since: 100, limit: 5000 })).toThrow();
    expect(() => parseDashboardWorkActivityRead({ since: 100, kind: 'task' })).toThrow();
    expect(() => parseDashboardWorkActivity({ activity: { records: [{ ...entry, completed: 3 }], truncated: false, stagnation: [] } })).toThrow('INVALID_DASHBOARD_ACTIVITY');
    expect(() => parseDashboardWorkActivity({ activity: { records: [], truncated: false, stagnation: [{ id: 'x', kind: 'task', title: 'x', status: 'done', updated_at: 1 }] } })).toThrow();
  });
  // Unit: weekly buckets are Monday-start and window-bounded; a record older than the
  // window must not be folded into the first visible week. No existing dashboard test
  // covers time bucketing of work records.
  it('buckets activity into bounded Monday-start weeks without importing older records', () => {
    const at = (day: string, fields: Partial<DashboardWorkActivityEntry>): DashboardWorkActivityEntry => ({
      sequence: 1, created_at: new Date(day + 'T12:00:00').getTime(), operation: 'update', actor: 'user',
      changed_items: 1, created_items: 0, completed: 0, cancelled: 0,
      verification: { reported_passed: 0, reported_failed: 0, not_run: 0, unknown: 0 }, ...fields });
    // 2026-12-11 is a Friday; its week starts Monday 2026-12-07.
    const weeks = dashboardActivityWeeks([
      at('2026-12-11', { completed: 2, changed_items: 3 }),
      at('2026-12-07', { created_items: 1, changed_items: 1, operation: 'create' }),
      at('2026-09-01', { completed: 9, changed_items: 9 }),
    ], new Date(2026, 11, 11, 15), 12);
    expect(weeks).toHaveLength(12);
    const current = weeks.at(-1)!;
    expect(current.start).toBe('2026-12-07');
    expect(current).toMatchObject({ created: 1, completed: 2, updated: 1 });
    expect(weeks.reduce((sum, week) => sum + week.completed, 0)).toBe(2);
    expect(weeks[0].start).toBe('2026-09-21');
  });
  // Unit / layout compatibility: adding the pulse card must not reset an existing
  // ten-card layout (the port contract keeps user positions). Minimal failure: a
  // customized pre-pulse layout passed through the production load path.
  it('adds the pulse card to existing layouts without resetting customized positions', () => {
    expect(DASHBOARD_CARD_IDS).toContain('pulse');
    expect(DEFAULT_BENTO_LAYOUT.find(item => item.id === 'pulse')).toBeTruthy();
    const customized = DEFAULT_BENTO_LAYOUT.filter(item => item.id !== 'pulse').map(item => item.id === 'today' ? { ...item, w: 6 } : item);
    const migrated = migratePulseCardLayout(customized);
    expect(migrated.find(item => item.id === 'today')).toMatchObject({ x: 0, y: 39, w: 6 });
    expect(migrated.find(item => item.id === 'pulse')).toBeTruthy();
    expect(migrated).toHaveLength(DASHBOARD_CARD_IDS.length);
    expect(migratePulseCardLayout(null)).toEqual(normalizeBentoLayout(null));
    const already = migratePulseCardLayout(DEFAULT_BENTO_LAYOUT);
    expect(already.filter(item => item.id === 'pulse')).toHaveLength(1);
  });
  // Unit / truthful heatmap: the production catalog only retains latest document
  // modification dates, and old work documents are not current cards. Existing card
  // tests do not cover the dashboard projection or future/missing timestamps.
  it('projects knowledge updates from current cards without importing legacy work', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('cards/note.md', patchMarkdown('', { type: 'card', card_id: 'one', title: 'Note' }, 'Current note'));
    await data.seed('legacy/goal.md', patchMarkdown('', { type: 'goal', title: 'Old goal' }, 'Not a work object'));
    const store = new LibraryService(data.host); await store.initialize();
    const now = new Date(2026, 11, 5, 12), current = store.files('notes');
    const files = current.map(file => ({ ...file, modifiedAt: now.getTime() }));
    const note = files.find(file => file.path === 'cards/note.md')!;
    const projection = dashboardKnowledge([...files, { ...note, path: 'missing.md', modifiedAt: 0 }, { ...note, path: 'future.md', modifiedAt: now.getTime()+86400000 }], now);
    expect(projection.cards.map(card => card.title)).not.toContain('Old goal');
    expect(projection.days).toHaveLength(365); expect(projection.days.at(-1)).toEqual({ date: '2026-12-05', count: 1 });
    store.dispose();
  });
  // Unit: section movement must move contained cards once, keep outside cards fixed,
  // and persist through the real board repository. Existing tests only move flat cards.
  it('moves a section with its contained cards and reopens the same grouped geometry', async () => {
    const data = fixture(); await data.initialize(); const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), file = await repository.createBoard('Group');
    const board = { version: 1 as const, items: [
      { id: 'group', kind: 'section' as const, x: 0, y: 0, width: 600, height: 500 },
      { id: 'inside', kind: 'card' as const, x: 50, y: 80, width: 280, height: 240, card: { id: 'path:inside.md', path: 'inside.md' } },
      { id: 'outside', kind: 'card' as const, x: 900, y: 80, width: 280, height: 240, card: { id: 'path:outside.md', path: 'outside.md' } },
    ], links: [] };
    expect(selectedCards(board, ['group']).map(item => item.id)).toEqual(['inside']);
    const moved = movePlacements(board, [{ id: 'group', x: 100, y: 200 }]);
    await repository.saveBoard(file, moved);
    const saved = await repository.readBoard(store.files('notes').find(item => item.path === file.path)!);
    expect(saved.items.find(item => item.id === 'inside')).toMatchObject({ x: 150, y: 280 });
    expect(saved.items.find(item => item.id === 'outside')).toMatchObject({ x: 900, y: 80 });
    const explicitlyMoved = movePlacements(board, [{ id: 'group', x: 100, y: 200 }, { id: 'inside', x: 150, y: 280 }]);
    expect(explicitlyMoved.items.find(item => item.id === 'inside')).toMatchObject({ x: 150, y: 280 });
    store.dispose();
  });
  // Unit: a later AI draft must not replace the accepted snapshot or self-approve;
  // accept/keep operations must survive normal saves. Prior review tests only hash one body.
  it('keeps the accepted body while reviewing an AI revision and can keep or accept the revision', async () => {
    const data = fixture(); await data.initialize(); const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), file = await repository.createNote('Accepted', 'Original accepted idea', { generated_by: 'ai' });
    const accepted = await repository.review(file, await repository.readCurrentText(file));
    const firstSnapshot = parseMetadata(splitMarkdown(accepted).frontmatter).kos_reviewed_body;
    const proposed = stampAgentCard(file.path, patchMarkdown(accepted, {}, 'Proposed new idea'), accepted);
    let current = store.files('notes').find(item => item.path === file.path)!;
    await store.saveText('notes', file.path, proposed, current.revision);
    expect(needsReview(proposed)).toBe(true);
    expect(splitMarkdown((await repository.reviewBase(proposed))!).body).toContain('Original accepted idea');
    current = store.files('notes').find(item => item.path === file.path)!;
    const kept = await repository.keepAccepted(current, proposed);
    expect(needsReview(kept)).toBe(false); expect(splitMarkdown(kept).body).toContain('Original accepted idea');
    current = store.files('notes').find(item => item.path === file.path)!;
    const next = await repository.review(current, proposed);
    expect(needsReview(next)).toBe(false);
    expect(splitMarkdown((await repository.reviewBase(next))!).body).toBe('Proposed new idea');
    expect(store.files('notes').some(item => item.path === firstSnapshot)).toBe(true);
    // The whiteboard's inline editor saves through the same entry: the owner's own prose is accepted, identity kept.
    current = store.files('notes').find(item => item.path === file.path)!;
    const revised = stampAgentCard(file.path, patchMarkdown(next, {}, 'AI again'), next);
    await store.saveText('notes', file.path, revised, current.revision);
    current = store.files('notes').find(item => item.path === file.path)!;
    const owned = await repository.saveEdit(current, current.revision, patchMarkdown(revised, {}, 'Owner wording'));
    expect(needsReview(owned)).toBe(false);
    expect(parseMetadata(splitMarkdown(owned).frontmatter).card_id).toBe(parseMetadata(splitMarkdown(accepted).frontmatter).card_id);
    expect(splitMarkdown((await repository.reviewBase(owned))!).body).toBe('Owner wording');
    store.dispose();
  });
  // Unit: only selected notes leave the view; App adapters own task submission.
  // Oversized bodies become exact source references.
  it('prepares explicit card context for App-owned task submission', async () => {
    const data = fixture(); await data.initialize(); const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), chosen = await repository.createNote('Chosen', 'chosen-body'), other = await repository.createNote('Other', 'must-not-send');
    const board = { version: 1 as const, items: [chosen, other].map((file, index) => ({ id: `p${index}`, kind: 'card' as const, x: index * 400, y: 0, width: 280, height: 240, card: cardRef(file) })), links: [] };
    const prepared = await prepareCardAiAction(store, 'notes', board, ['p0'], 'summarize', 'stable-request', 'Summary');
    expect(prepared.request.prompt).toContain('chosen-body'); expect(prepared.request.prompt).not.toContain('must-not-send');
    expect(prepared.request.prompt).toContain(JSON.stringify(cardRef(chosen).id));
    expect(validCardAiRequest(prepared.request)).toBe(true);
    const latest = store.files('notes').find(item => item.path === chosen.path)!;
    await store.saveText('notes', latest.path, patchMarkdown(await repository.readCurrentText(latest), {}, 'long-body'.repeat(5000)), latest.revision);
    const referenced = await prepareCardAiAction(store, 'notes', board, ['p0'], 'compare', 'large-request', 'Compare');
    expect(referenced.request.prompt.length).toBeLessThanOrEqual(32768);
    expect(referenced.request.prompt).toContain('expected_hash'); expect(referenced.request.prompt).not.toContain('long-body');
    store.dispose();
  });
  // Unit: user's Card/Whiteboard contract. Existing queue tests don't cover shared
  // card identity, board placements, or content-bound review. Minimal: one card,
  // two boards, and an offline restart through the real LibraryService/CloudVault.
  it('reopens offline cards and boards and syncs shared references without copying their content', async () => {
    const data = fixture(); await data.initialize();
    const first = new LibraryService(data.host); await first.initialize(); data.setOffline(true);
    const repository = new CardRepository(first, 'notes');
    const card = await repository.createNote('同一想法', '共享正文');
    const boards = await Promise.all([repository.createBoard('学习'), repository.createBoard('创作')]);
    for (const board of boards) await repository.saveBoard(board, { version: 1, items: [{ id: 'placement', kind: 'card', card: cardRef(card), x: 10, y: 20, width: 280, height: 240 }], links: [] });
    first.dispose();
    const next = new LibraryService(data.host); await next.ready();
    const reopened = new CardRepository(next, 'notes');
    expect(cardsFromFiles(next.files('notes')).map(item => item.title)).toEqual(['同一想法']);
    for (const board of boards) {
      const saved = await reopened.readBoard(next.files('notes').find(item => item.path === board.path)!);
      expect(resolveCard(saved.items[0].card!, next.files('notes'))?.path).toBe(card.path);
      expect(JSON.stringify(saved)).not.toContain('共享正文');
    }
    data.setOffline(false); await next.refresh();
    expect(next.getSnapshot().pending).toEqual([]);
    // A second local replica downloads from the same synthetic cloud, no Mac mirror needed.
    const deviceLocal = new Map<string, unknown>();
    const device = new LibraryService({ async call<T>(operation: string, raw?: unknown) {
      const args = raw as { key: string; value: unknown };
      if (operation === 'get') return deviceLocal.get(args.key) as T;
      if (operation === 'set') { deviceLocal.set(args.key, args.value); return undefined as T; }
      if (operation === 'remove') { deviceLocal.delete(args.key); return undefined as T; }
      return data.host.call<T>(operation, raw);
    } });
    await device.initialize();
    const copiedBoard = await new CardRepository(device, 'notes').readBoard(device.files('notes').find(item => item.path === boards[0].path)!);
    const copiedCard = resolveCard(copiedBoard.items[0].card!, device.files('notes'))!;
    expect(await device.readText('notes', copiedCard)).toContain('共享正文');
    // Removing a placement never removes the original card or its other appearance.
    await reopened.saveBoard(next.files('notes').find(item => item.path === boards[0].path)!, { version: 1, items: [], links: [] });
    expect(cardsFromFiles(next.files('notes'))).toHaveLength(1);
    expect((await reopened.readBoard(next.files('notes').find(item => item.path === boards[1].path)!)).items).toHaveLength(1);
    device.dispose(); next.dispose();
  });
  it('keeps card references across moves and does not substitute reused paths', async () => {
    const data = fixture(); await data.initialize(); const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), card = await repository.createNote('Identity', 'Original');
    await store.refresh(); const original = store.files('notes').find(file => file.path === card.path)!;
    const reference = cardRef(original);
    await store.move('notes', original.path, 'cards/renamed.md', original.revision); await store.refresh();
    expect(resolveCard(reference, store.files('notes'))?.path).toBe('cards/renamed.md');
    expect(resolveCard(reference, [{ ...original, frontmatter: 'type: card\ncard_id: replacement', documentId: 'replacement' }])).toBeUndefined();
    store.dispose();
  });
  it('reviews the exact AI body while keeping layout and tag changes outside review', async () => {
    const data = fixture(); await data.initialize(); const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes');
    const card = await repository.createNote('AI thought', 'Unverified idea', { generated_by: 'ai' });
    const text = await store.readText('notes', card); expect(needsReview(text)).toBe(true);
    await repository.review(card, text);
    const reviewed = await store.readText('notes', store.files('notes').find(file => file.path === card.path)!);
    expect(needsReview(reviewed)).toBe(false);
    expect(needsReview(patchMarkdown(reviewed, { tags: ['another topic'] }))).toBe(false);
    expect(needsReview(patchMarkdown(reviewed, {}, 'Changed by AI'))).toBe(true);
    store.dispose();
  });
  // Unit: kos-convergence §2. One resource note per source collects highlights and AI
  // breakdown; splitting copies chosen entries into a card that keeps the source and position,
  // and the note keeps its text. Gap: no prior coverage. Minimal: two highlights, one AI entry.
  it('collects highlights in one resource note per source and splits entries into a sourced card', async () => {
    const data = fixture(); await data.initialize(); await data.seed('books/book.md', '# Book\n\nAlpha. Beta.');
    const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), source = store.files('notes').find(file => file.path === 'books/book.md')!;
    const first = await repository.addHighlight(source, 'Alpha.', 'markdown:1', '第 1 段', 'my note', 'b-reader-mark');
    // Explicit re-export of an already saved reader mark must not duplicate or
    // overwrite that resource entry (umeda-bookshelf: unknown write receipts).
    expect((await repository.addHighlight(source, 'Alpha.', 'markdown:1', '第 1 段', 'my note', 'b-reader-mark')).id).toBe(first.id);
    await expect(repository.addHighlight(source, 'Changed quote', 'markdown:1', '第 1 段', '', 'b-reader-mark')).rejects.toThrow('RESOURCE_ENTRY_CHANGED');
    const second = await repository.addHighlight(store.files('notes').find(file => file.path === source.path)!, 'Beta.', 'markdown:2', '第 2 段', '');
    expect(second.file.path).toBe(first.file.path);
    const noteFile = () => store.files('notes').find(file => file.path === first.file.path)!;
    const withAi = appendResourceEntry(await store.readText('notes', noteFile()), { by: 'ai', section: '第一章', text: 'AI 拆解要点', label: 'p.3' });
    await store.saveText('notes', first.file.path, withAi.text, noteFile().revision);
    const noteText = await store.readText('notes', noteFile());
    expect(parseResourceEntries(noteText).map(entry => [entry.by, entry.text])).toEqual([['human', '> Alpha.\n\nmy note'], ['human', '> Beta.'], ['ai', 'AI 拆解要点']]);
    expect(needsReview(noteText)).toBe(false);
    const card = await repository.splitEntries(noteFile(), [first.id, withAi.id], 'Alpha 与要点相关');
    const cardText = await store.readText('notes', store.files('notes').find(file => file.path === card.path)!);
    const meta = parseMetadata(splitMarkdown(cardText).frontmatter);
    expect(meta).toMatchObject({ source_card: cardRef(source), source_location: 'markdown:1', source_blocks: [first.id, withAi.id], generated_by: 'mixed' });
    expect(needsReview(cardText)).toBe(true);
    const after = await store.readText('notes', noteFile());
    expect(after).toContain('> Alpha.'); expect(after).toContain('AI 拆解要点');
    expect(parseResourceEntries(after).find(entry => entry.id === first.id)?.splits).toEqual([card.path]);
    store.dispose();
  });
  // Unit / current KOS model: exporting one reader mark twice returns one
  // sourced excerpt, not a new legacy resource note or an overwritten draft.
  it('saves a reader mark as a single excerpt with a stable reference to its position', async () => {
    const data = fixture(); await data.initialize();
    const store = new LibraryService(data.host); await store.initialize();
    await store.saveText('notes', 'sources/a.md', '# Source', 0);
    const source = store.files('notes').find(file => file.path === 'sources/a.md')!;
    const repo = new CardRepository(store, 'notes');
    const excerpt = await repo.saveExcerpt(source, 'Selected words', 'markdown:1', '段落 1', 'My note', 'mark-1');
    const repeated = await repo.saveExcerpt(source, 'Selected words', 'markdown:1', '段落 1', '', 'mark-1');
    expect(repeated.path).toBe(excerpt.path);
    const contents = splitMarkdown(await store.readText('notes', repeated));
    expect(parseMetadata(contents.frontmatter)).toMatchObject({ card_kind: 'excerpt', source_card: { path: source.path }, source_location: 'markdown:1' });
    expect(contents.body).toContain('My note');
    expect(store.files('notes')).toHaveLength(2);
    store.dispose();
  });

  // Unit: kos-convergence §5 (highlight collection). Reader marks and resource-note entries
  // live in two stores; the collection must show both, drop tombstoned marks, attach each to
  // its source, and count unreadable records instead of failing. Gap: no prior coverage.
  it('collects reader marks and resource-note entries, skipping deleted marks', async () => {
    const data = fixture(); await data.initialize(); await data.seed('books/a.md', '# A');
    const store = new LibraryService(data.host); await store.initialize();
    const source = store.files('notes').find(file => file.path === 'books/a.md')!, reading = readerIdentity('notes', source).readingPath;
    const mark = (id: string, text: string) => ({ id, sourcePath: source.path, documentPath: source.path, extractPath: reading, kind: 'markdown', location: `annotation:${id}`, positionLabel: '', text, note: '', color: 'blue', anchor: { format: 'markdown', quote: text }, createdAt: '2026-11-27T00:00:00Z', updatedAt: '2026-11-27T00:00:00Z' });
    await store.saveText('notes', reading, JSON.stringify({ version: 1, path: source.path, documentHash: source.hash, annotations: [mark('kept', 'Kept mark'), mark('gone', 'Gone mark')], deleted: { gone: '2026-11-28T00:00:00Z' } }), 0);
    await store.saveText('notes', '90_系统/umeda/reading/broken.json', '{', 0);
    await new CardRepository(store, 'notes').addHighlight(store.files('notes').find(file => file.path === source.path)!, 'Note entry', 'markdown:1', '', '');
    const result = await collectHighlights(store, 'notes');
    expect(result.items.map(item => [item.origin, item.text, item.source?.path])).toEqual([['mark', 'Kept mark', source.path], ['note', '> Note entry', source.path]]);
    expect(result.unreadable).toBe(1);
    store.dispose();
  });
  // Unit: kos-convergence §5 (mentions and backlinks). A backlink counts only when a
  // wikilink resolves to the target: a plain mention of the name, a link inside a code
  // block, or a link to a same-named file elsewhere must not count, and text not on this
  // device is reported as uncovered. Gap: no prior link coverage. Minimal: five notes.
  it('lists only resolved wikilinks as backlinks and reports search coverage', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('ideas/Focus.md', '# Focus'); await data.seed('other/Focus.md', '# Other focus');
    await data.seed('notes/unread.md', 'never opened [[ideas/Focus]]');
    const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), files = () => store.files('notes');
    const target = files().find(file => file.path === 'ideas/Focus.md')!;
    const linking = await repository.createNote('Links here', `See ${mentionLink(target)} for context.`);
    await repository.createNote('Name only', 'Focus matters, but no link.');
    await repository.createNote('Code only', '```\n[[ideas/Focus]]\n```');
    await repository.createNote('Wrong file', 'Compare [[other/Focus]].');
    const result = await repository.backlinks(files().find(file => file.path === target.path)!);
    // The index excerpt narrows candidates, so a not-yet-downloaded note that truly links is found too.
    expect(result.links.map(link => link.file.path).sort()).toEqual([linking.path, 'notes/unread.md'].sort());
    expect(result.links.find(link => link.file.path === linking.path)?.snippet).toContain('See Focus for context.');
    expect(result.covered).toBeLessThan(result.total);
    store.dispose();
  });
  // Unit: full-text link index, multi-occurrence/frontmatter/PDF backlinks, unlinked mentions
  // conversion, outgoing links and whiteboard graph edges. Gap: prior test only checked single-hit
  // backlinks within excerpt range. Minimal: long note (>600 chars), PDF, canvas board, unlinked note.
  it('indexes full-text links beyond 600 chars, converts unlinked mentions, tracks outgoing links and board edges', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('books/DesignBook.pdf', new Uint8Array([37, 80, 68, 70]));
    const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), files = () => store.files('notes');
    const target = await repository.createNote('First Principles', 'Core mental model.');
    const pdf = files().find(file => file.path === 'books/DesignBook.pdf')!;
    const padding = 'a '.repeat(420);
    const targetNoExt = target.path.replace(/\.md$/, '');
    const longNote = await repository.createNote(
      'Deep Analysis',
      `First reference [[${targetNoExt}#Summary|First Principles]].\n\n${padding}\n\nTail link ${mentionLink(target)} and [[Missing Concept|新概念]] plus ![[books/DesignBook.pdf]] and inline \`[[${target.path}]]\`.`,
      { related_note: `[[${targetNoExt}]]` },
    );
    const plainMention = await repository.createNote('Draft Thoughts', 'Applying First Principles helps break down complex systems.');
    const board = await repository.createBoard('Synthesis');
    await repository.saveBoard(board, {
      version: 1,
      items: [
        { id: 'n1', kind: 'card', x: 0, y: 0, width: 240, height: 180, card: cardRef(target) },
        { id: 'n2', kind: 'card', x: 320, y: 0, width: 240, height: 180, card: cardRef(longNote) },
      ],
      links: [{ id: 'e1', from: 'n1', to: 'n2', label: '启发' }],
    });

    // Full-text linkIndex captures links past 600 chars, frontmatter links, embeds and whiteboard edges.
    const index = await store.linkIndex('notes');
    const longDoc = index.documents.find(doc => doc.path === longNote.path)!;
    expect(longDoc.links.some(link => link.inFrontmatter && link.path === target.path.replace(/\.md$/, ''))).toBe(true);
    expect(longDoc.links.some(link => link.subpath === 'Summary')).toBe(true);
    expect(longDoc.links.some(link => link.embed && link.path === 'books/DesignBook.pdf')).toBe(true);
    expect(index.boardEdges).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: board.path, target: target.path, kind: 'board-contains' }),
      expect.objectContaining({ source: target.path, target: longNote.path, kind: 'board-link', label: '启发' }),
    ]));

    // Multi-occurrence backlinks (frontmatter + top + tail past 600 chars, excluding inline code) + PDF backlinks.
    const bl = await repository.backlinks(files().find(file => file.path === target.path)!);
    const group = bl.groups.find(item => item.file.path === longNote.path)!;
    expect(group.occurrences).toHaveLength(3);
    expect(group.occurrences.filter(occ => occ.inFrontmatter)).toHaveLength(1);
    const pdfBl = await repository.backlinks(pdf);
    expect(pdfBl.groups.map(item => item.file.path)).toEqual([longNote.path]);

    // Unlinked mention detection and explicit one-click conversion into wikilink.
    const unlinked = await repository.unlinkedMentions(files().find(file => file.path === target.path)!);
    const found = unlinked.mentions.find(m => m.file.path === plainMention.path)!;
    expect(found.term).toBe('First Principles');
    await repository.linkMention(found.file, found, files().find(file => file.path === target.path)!);
    expect(await repository.readCurrentText(files().find(file => file.path === plainMention.path)!))
      .toContain(`Applying [[${target.path.replace(/\.md$/, '')}|First Principles]] helps`);
    const afterConvert = await repository.backlinks(files().find(file => file.path === target.path)!);
    expect(afterConvert.groups.map(item => item.file.path).sort()).toEqual([longNote.path, plainMention.path].sort());
    // Stale mention range must be rejected rather than corrupting prose.
    await expect(repository.linkMention(found.file, found, target)).rejects.toThrow('MENTION_RANGE_CHANGED');

    // Outgoing links split resolved vs unresolved, and createLinkedNote materializes ghost targets.
    const outgoing = await repository.outgoingLinks(files().find(file => file.path === longNote.path)!);
    expect(outgoing.resolved.map(item => item.file.path).sort()).toEqual([pdf.path, target.path].sort());
    expect(outgoing.unresolved).toEqual([{ reference: 'Missing Concept', label: '新概念', count: 1 }]);
    const created = await repository.createLinkedNote('Missing Concept', '新概念');
    expect(created.path).toMatch(/^cards\/.+\.md$/);
    expect(created.frontmatter).toContain('title: 新概念');
    store.dispose();
  });
  // Unit: Obsidian-style d3-force layout + screen-space label culling. Gap: prior naive force
  // simulation collapsed symmetric siblings (e.g. chapter summaries sharing identical book/tag links)
  // onto identical coordinates and stacked their text labels into black blobs.
  it('separates symmetric sibling clusters with zero node overlap and prevents label box collisions', () => {
    const nodes = [
      { id: 'tag:LLM', degree: 8 },
      { id: 'book:Main', degree: 8 },
      ...Array.from({ length: 8 }, (_, i) => ({ id: `chapter-${i}`, degree: 2 })),
    ];
    const edges = [
      ...Array.from({ length: 8 }, (_, i) => ({ source: `chapter-${i}`, target: 'tag:LLM' })),
      ...Array.from({ length: 8 }, (_, i) => ({ source: `chapter-${i}`, target: 'book:Main' })),
    ];
    const { simulation, simNodes } = createGraphSimulation(nodes, edges, {
      centerForce: 100, repulsion: 100, linkForce: 100, linkDist: 96, nodeScale: 100,
    });
    simulation.tick(180);

    // Every pair of nodes must stay separated beyond their combined visual radii.
    for (let i = 0; i < simNodes.length; i++) {
      for (let j = i + 1; j < simNodes.length; j++) {
        const a = simNodes[i], b = simNodes[j];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const minVisual = nodeVisualRadius(a.degree, 100) + nodeVisualRadius(b.degree, 100) + 10;
        expect(dist).toBeGreaterThan(minVisual);
      }
    }

    // Longer CJK titles get bounded extra physical clearance compared to short titles.
    expect(nodeCollideRadius(2, 100, '测试时计算最优扩展')).toBeGreaterThan(nodeCollideRadius(2, 100, 'AI'));

    // Stacked long labels must stay strictly below their own circle, never overlap each other,
    // never cover another node's circle obstacle, and hide dimmed non-neighbors when focused.
    const candidates = simNodes.map((n, idx) => ({
      id: n.id,
      text: `摘要：Chapter ${idx + 1}`,
      sx: 300 + (idx % 3) * 4,
      sy: 240 + Math.floor(idx / 3) * 4,
      screenRadius: 8,
      width: 110,
      height: 13,
      degree: n.degree,
      isFocus: n.id === 'tag:LLM',
      isNeighbor: n.id.startsWith('chapter-'),
    }));
    const obstacles = candidates.map(c => ({ id: c.id, sx: c.sx, sy: c.sy, screenRadius: c.screenRadius }));
    const placed = selectVisibleLabels(candidates, {
      zoom: 1, textFade: 62, viewportWidth: 920, viewportHeight: 640, hasFocus: true, obstacles,
    });
    expect(placed.some(l => l.id === 'tag:LLM')).toBe(true);
    expect(placed.some(l => l.id === 'book:Main')).toBe(false); // dimmed non-neighbor stays hidden
    for (const label of placed) {
      const origin = candidates.find(c => c.id === label.id)!;
      expect(label.y).toBeGreaterThan(origin.sy); // always strictly below its own circle
      if (!label.isFocus) {
        for (const obs of obstacles) {
          if (obs.id === label.id) continue;
          const pad = obs.screenRadius + 3;
          const hitsCircle = label.rect.left < obs.sx + pad && label.rect.right > obs.sx - pad
            && label.rect.top < obs.sy + pad && label.rect.bottom > obs.sy - pad;
          expect(hitsCircle).toBe(false);
        }
      }
    }
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i].rect, b = placed[j].rect;
        const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        expect(overlap).toBe(false);
      }
    }
  });
  // Unit: boards are JSON Canvas so other canvas tools open them. Gap: earlier tests only
  // used Markdown boards. Minimal: one canvas with a file node, a group, a node type Umeda
  // cannot show, and a moved card. Saving must keep foreign content and follow the move.
  it('saves JSON Canvas boards without dropping foreign nodes and follows moved cards', async () => {
    const data = fixture(); await data.initialize(); await data.seed('notes/idea.md', '# Idea');
    await data.seed('whiteboards/Shared.canvas', JSON.stringify({ nodes: [
      { id: 'f', type: 'file', file: 'notes/idea.md', x: 0, y: 0, width: 300, height: 200, color: '4' },
      { id: 'g', type: 'group', label: 'Group', x: -40, y: -60, width: 400, height: 300 },
      { id: 'web', type: 'link', url: 'https://example.com', x: 500, y: 0, width: 300, height: 200 },
    ], edges: [{ id: 'e1', fromNode: 'f', toNode: 'web' }, { id: 'e2', fromNode: 'g', toNode: 'f', label: '包含' }] }));
    const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), files = () => store.files('notes');
    const canvas = files().find(file => file.path === 'whiteboards/Shared.canvas')!;
    expect(isWhiteboard(canvas)).toBe(true);
    const board = await repository.readBoard(canvas);
    expect(board.items.map(item => [item.id, item.kind])).toEqual([['f', 'card'], ['g', 'section']]);
    expect(board.links).toMatchObject([{ id: 'e2', label: '包含' }]);
    const note = files().find(file => file.path === 'notes/idea.md')!;
    await store.move('notes', note.path, 'notes/moved.md', note.revision); await store.refresh();
    await repository.saveBoard(files().find(file => file.path === canvas.path)!, { ...board, items: board.items.map(item => item.id === 'g' ? { ...item, text: 'Renamed' } : item) });
    const saved = JSON.parse(await store.readText('notes', files().find(file => file.path === canvas.path)!));
    expect(saved.nodes.find((node: { id: string }) => node.id === 'f')).toMatchObject({ file: 'notes/moved.md', color: '4' });
    expect(saved.nodes.find((node: { id: string }) => node.id === 'g').label).toBe('Renamed');
    expect(saved.nodes.find((node: { id: string }) => node.id === 'web')).toMatchObject({ type: 'link', url: 'https://example.com' });
    expect(saved.edges.map((edge: { id: string }) => edge.id).sort()).toEqual(['e1', 'e2']);
    await data.seed('whiteboards/Broken.canvas', '{"nodes":[{"id":"x"}]}');
    await store.refresh();
    const broken = files().find(file => file.path === 'whiteboards/Broken.canvas')!, before = await store.readText('notes', broken);
    await expect(repository.saveBoard(broken, { version: 1, items: [], links: [] })).rejects.toThrow('INVALID_WHITEBOARD');
    expect(await store.readText('notes', broken)).toBe(before);
    store.dispose();
  });
  it('preserves an unreadable future whiteboard instead of resetting it', async () => {
    const data = fixture(); await data.initialize(); await data.seed('whiteboards/future.md', patchMarkdown('', { type: 'whiteboard', title: 'Future' }, '{"version":2,"items":[],"links":[]}'));
    const store = new LibraryService(data.host); await store.initialize(); const file = store.files('notes')[0];
    const before = await store.readText('notes', file);
    await expect(new CardRepository(store, 'notes').saveBoard(file, { version: 1, items: [], links: [] })).rejects.toThrow('INVALID_WHITEBOARD');
    expect(await store.readText('notes', file)).toBe(before);
    expect(() => parseWhiteboard(patchMarkdown('', {}, '{"version":1,"items":[],"links":[{"id":"x","from":"missing","to":"missing"}]}'))).toThrow();
    store.dispose();
  });
  // 测试价值
  // - 生产入口与可观察结果：CardRepository.renameBoard；旧 Markdown 白板保留路径与正文，
  //   只把 frontmatter title 改成新名称，且不产生文件移动。
  // - Bug／规则依据：白板重命名需求；画布与旧 Markdown 的名称真相源不同，不能统一走 move。
  // - 现有覆盖缺口：相邻删除用例只覆盖 .canvas，旧白板保存用例只验证不重置损坏内容。
  // - 最小失败输入：一张带未知 frontmatter 字段和 JSON 正文的旧 Markdown 白板。
  // - tier：unit；真实 LibraryService 与内存 CloudVault，无网络。
  it('renames a legacy Markdown whiteboard in frontmatter without moving its file', async () => {
    const data = fixture(); await data.initialize();
    const body = '{"version":1,"items":[],"links":[]}';
    await data.seed('whiteboards/legacy.md', patchMarkdown('', { type: 'whiteboard', title: '旧名称', owner_field: '保留' }, body));
    const store = new LibraryService(data.host); await store.initialize();
    const repository = new CardRepository(store, 'notes'), file = store.files('notes')[0];

    const renamed = await repository.renameBoard(file, '新名称');

    expect(renamed.path).toBe(file.path);
    const saved = splitMarkdown(await store.readText('notes', renamed));
    expect(parseMetadata(saved.frontmatter)).toMatchObject({ type: 'whiteboard', title: '新名称', owner_field: '保留' });
    expect(saved.body).toBe(body);
    expect(store.getSnapshot().moves ?? []).toEqual([]);
    store.dispose();
  });
  // Unit / Vault protocol: exercise app-initiated deletion through the view bridge.
  // Existing history coverage deletes outside the app. One board referencing one note
  // must survive a stale request and offline edit, then be recoverable without touching the note.
  it('moves only the confirmed whiteboard revision to trash and can restore it', async () => {
    const data = fixture(); await data.initialize();
    const path = 'whiteboards/Test.canvas', notePath = 'cards/idea.md';
    const text = '{"nodes":[{"id":"n","type":"file","file":"cards/idea.md","x":0,"y":0,"width":100,"height":100}],"edges":[]}';
    const original = await data.seed(path, '{"nodes":[],"edges":[]}');
    const note = await data.seed(notePath, '# Idea');
    const service = new LibraryService(data.host); await service.initialize();
    const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) {
      return await dispatchLibrary(service, input) as T;
    } }, listener => service.subscribe(() => listener(service.getSnapshot())));
    await client.ready();
    const newer = await data.seed(path, text, original.revision);
    await expect(client.deleteWhiteboard('notes', path, original.revision)).rejects.toMatchObject({ status: 409 });
    await client.refresh();
    await expect(client.deleteWhiteboard('notes', notePath, note.revision)).rejects.toThrow('INVALID_WHITEBOARD');
    data.setOffline(true);
    const edited = text.replace('"x":0', '"x":42');
    await client.saveText('notes', path, edited, newer.revision);
    await expect(client.deleteWhiteboard('notes', path, newer.revision)).rejects.toMatchObject({ status: 423 });
    data.setOffline(false); await client.refresh();
    const current = client.files('notes').find(file => file.path === path)!;
    await client.deleteWhiteboard('notes', path, current.revision);
    const [deleted] = client.getSnapshot().catalog.trash!.notes;
    expect(deleted).toMatchObject({ path, documentId: current.documentId, deleted: true });
    expect(client.files('notes').map(file => [file.path, file.revision])).toEqual([[notePath, note.revision]]);
    const replacement = await new CardRepository(client, 'notes').createBoard('Test');
    expect(replacement.path).toBe('whiteboards/Test 2.canvas');
    await client.restore('notes', path, current.revision, deleted.revision);
    const restored = client.files('notes').find(file => file.path === path)!;
    expect(await client.readText('notes', restored)).toBe(edited);
    client.dispose(); service.dispose();
  });
  // Unit: real UI bridge timing regression found in whiteboard smoke. A save reply
  // can still carry revision zero after the host has already acknowledged the file.
  it('opens a new board when its acknowledgement overtakes the view snapshot', async () => {
    const data = fixture(); await data.initialize(); const service = new LibraryService(data.host); await service.initialize();
    const client = new LibraryClient({ async call<T>(operation: string, raw?: unknown) {
      expect(operation).toBe('library');
      const result = await dispatchLibrary(service, raw);
      if ((raw as { command: string }).command === 'saveText') await service.refresh();
      return result as T;
    } }, () => () => {});
    const repository = new CardRepository(client, 'notes');
    const board = await repository.createBoard('Immediately open');
    expect(board.revision).toBe(0);
    expect(board.path).toBe('whiteboards/Immediately open.canvas');
    expect(await repository.readBoard(board)).toMatchObject({ version: 1, items: [], links: [] });
    client.dispose(); service.dispose();
  });
  // Unit/U06: incomplete extraction must not claim complete coverage; stale-version
  // text must never be searchable as the current book. Existing tests only index Markdown.
  it('reopens partial book indexes, exposes complete offline hits with locators, and excludes replaced books', async () => {
    const data=fixture();await data.initialize();await data.seed('book.pdf',new Uint8Array([1,2,3]));
    const initial=new LibraryService(data.host);await initial.initialize();const book=initial.files('notes')[0];
    await initial.indexBookPart('notes',book,0,{text:'第一部分 长期上下文',location:'page:1',label:'1'});
    expect((await initial.search('notes','上下文')).hits).toEqual([]);initial.dispose();
    const next=new LibraryService(data.host);await next.ready();
    expect(next.getSnapshot().bookIndexes?.[`notes:${book.hash}`].complete).toBe(false);
    await next.indexBookPart('notes',book,0,{text:'第一部分 长期上下文',location:'page:1',label:'1'});
    await next.indexBookPart('notes',book,1,{text:'第二部分 恢复能力',location:'page:2',label:'2'});
    await next.completeBookIndex('notes',book,2);data.setOffline(true);
    const result=await next.search('notes','恢复能力');
    expect(result.covered).toBe(1);expect(result.total).toBe(1);
    expect(result.hits[0]).toMatchObject({location:'page:2',label:'2',snippet:'第二部分 恢复能力'});
    data.setOffline(false);await data.seed('book.pdf',new Uint8Array([4,5,6]),book.revision);await next.refresh();
    expect((await next.search('notes','恢复能力')).hits).toEqual([]);
    await expect(next.indexBookPart('notes',book,2,{text:'late',location:'page:3',label:'3'})).rejects.toMatchObject({status:409});
    next.dispose();
  });
  // Unit/U04: queued renames survive process recreation and keep edits addressed to
  // their original identity until the CAS receipt. Existing move test required a network.
  it('replays a durable offline rename after edits and preserves identity and cached reads', async () => {
    const data = fixture(); await data.initialize(); await data.seed('before.md', '# original');
    const first = new LibraryService(data.host); await first.initialize();
    const original = first.files('notes')[0]; await first.readText('notes', original);
    data.setOffline(true);
    await first.saveText('notes', original.path, '# before rename', original.revision); await first.refresh();
    await first.move('notes', original.path, 'folder/after.md', original.revision); await first.refresh();
    expect(first.files('notes').map(file => file.path)).toEqual(['folder/after.md']);
    await first.saveText('notes', 'folder/after.md', '# after rename', original.revision); await first.refresh();
    first.dispose();
    const next = new LibraryService(data.host); await next.ready();
    expect(next.getSnapshot().moves).toHaveLength(1);
    expect(await next.readText('notes', next.files('notes')[0])).toBe('# after rename');
    expect((await next.search('notes', 'after rename')).hits[0].file.path).toBe('folder/after.md');
    data.setOffline(false); await next.refresh();
    expect(next.getSnapshot().moves).toEqual([]); expect(next.getSnapshot().pending).toEqual([]);
    expect(next.files('notes')[0].documentId).toBe(original.documentId);
    expect(next.files('notes')[0].path).toBe('folder/after.md');
    expect(await next.readText('notes', next.files('notes')[0])).toBe('# after rename'); next.dispose();
  });
  // Unit/U04: a committed move with a lost receipt is ambiguous. Retry must recognize
  // identity/alias and leave a different document subsequently created at the old path.
  it('recovers a lost move receipt without hiding or moving a reused source path', async () => {
    const data = fixture(); await data.initialize(); await data.seed('before.md', '# original');
    let lose = true;
    const port: WorkbenchHost = { async call<T>(operation: string, raw?: unknown) {
      const result = await data.host.call<T>(operation, raw);
      if (lose && operation === 'http' && (raw as {path:string}).path.endsWith('/move')) {
        lose = false; const tombstone = JSON.parse((await data.callHttp('/api/vaults/notes/stat?path=before.md')).body);
        await data.seed('before.md', '# unrelated new document', tombstone.revision); data.setOffline(true);
        throw new Error('lost response');
      }
      return result;
    } };
    const first = new LibraryService(port); await first.initialize(); const original = first.files('notes')[0];
    await first.move('notes', 'before.md', 'after.md', original.revision); await first.refresh();
    expect(first.getSnapshot().moves).toHaveLength(1);
    await expect(first.saveText('notes','after.md','# ambiguous',original.revision)).rejects.toMatchObject({status:423});
    first.dispose();
    data.setOffline(false); const next = new LibraryService(port); await next.initialize();
    expect(next.getSnapshot().moves).toEqual([]);
    expect(next.files('notes').map(file => file.path).sort()).toEqual(['after.md','before.md']);
    expect(await next.readText('notes', next.files('notes').find(file => file.path === 'before.md')!)).toBe('# unrelated new document');
    expect(next.files('notes').find(file => file.path === 'after.md')!.documentId).toBe(original.documentId); next.dispose();
  });
  // Unit/U04: an occupied destination must remain untouched and the operation retained
  // for an explicit cancel/retry, rather than a generic failed request or overwrite.
  it('retains a conflicting offline move and allows explicit retry after the target is free', async () => {
    const data = fixture(); await data.initialize(); await data.seed('before.md', '# original');
    const store = new LibraryService(data.host); await store.initialize(); const original = store.files('notes')[0];
    data.setOffline(true); await store.move('notes','before.md','after.md',original.revision); await store.refresh();
    const target = await data.seed('after.md','# other') as {revision:number};
    data.setOffline(false); await store.refresh();
    expect(store.getSnapshot().moves?.[0].status).toBe('conflict');
    expect(store.files('notes')).toHaveLength(2);
    await data.callHttp('/api/vaults/notes/file?path=after.md','DELETE',undefined,{'x-vault-base-revision':String(target.revision)});
    await store.retryMove('notes',store.getSnapshot().moves![0].id);
    expect(store.getSnapshot().moves).toEqual([]);
    expect(store.files('notes').map(file => file.path)).toEqual(['after.md']); store.dispose();
  });

  // Unit/U09: a bridge may piggyback the same snapshot on a query reply. Publishing it
  // again can restart a view's query effect forever; older tests only rejected stale sequences.
  it('does not republish an identical host snapshot when a query response repeats it', async () => {
    const data=fixture();await data.initialize();
    const service=new LibraryService(data.host);await service.initialize();
    let receive!: (value:WorkbenchSnapshot)=>void;
    const client=new LibraryClient({call:async()=>service.getSnapshot() as any}, listener=>{receive=listener;return()=>{};});
    let notices=0;client.subscribe(()=>notices++);
    await client.ready();const before=notices;
    receive(structuredClone(service.getSnapshot()));
    expect(notices).toBe(before);client.dispose();service.dispose();
  });
  // Unit/U06: search must match text past the summary, include pending local edits and
  // make zero network calls. Previous tests only covered frontmatter/reader-local queries.
  it('pins text for offline full-body search and sees unsynced edits without a request', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('long.md', '# Title\n' + 'padding '.repeat(250) + '\n中文查询必须找到这里。');
    const store = new LibraryService(data.host); await store.initialize();
    expect((await store.search('notes', '中文')).covered).toBe(0);
    await store.pinOffline('notes'); await store.syncOffline();
    expect(store.getSnapshot().downloads?.[0].status).toBe('ready');
    data.setOffline(true);
    const result = await store.search('notes', '中文');
    expect(result.hits.map(hit => hit.file.path)).toEqual(['long.md']);
    expect(result.hits[0].snippet).toContain('中文查询');
    expect(result.covered).toBe(1);
    await store.saveText('notes','long.md','# title\n本机未同步的内容',store.files('notes')[0].revision);
    expect((await store.search('notes','未同步')).hits).toHaveLength(1);
    expect((await store.search('notes','中文')).hits).toHaveLength(0);
    store.dispose();
  });
  // Unit/U07: a cancelled/terminated download retains completed chunks; its late reply
  // cannot mark the cancelled job complete. Minimal input crosses one 256 KiB boundary.
  it('resumes an interrupted offline attachment from persisted chunks after service recreation', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('book.pdf',new Uint8Array(600 * 1024).fill(31));
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), second = new Promise<void>(resolve => { reached = resolve; });
    const requests: number[] = [];
    let pause = true;
    const host: WorkbenchHost = { async call<T>(op: string, raw?: unknown): Promise<T> {
      const p = raw as {path?:string};
      if(op==='http' && p.path?.includes('encoding=base64')) {
        const offset=Number(new URL('https://fixture.invalid'+p.path).searchParams.get('offset'));requests.push(offset);
        if(pause && offset===256*1024){reached();await gate;}
      }
      return data.host.call(op,raw);
    } };
    const initial=new LibraryService(host);await initial.initialize();await initial.pinOffline('notes','book.pdf');await second;
    await initial.cancelOffline('notes','book.pdf');initial.dispose();release();await initial.syncOffline();
    requests.length=0;pause=false;
    const next=new LibraryService(host);await next.initialize();await next.pinOffline('notes','book.pdf');await next.syncOffline();
    expect(requests).toEqual([256*1024,512*1024]);
    expect(next.getSnapshot().downloads?.[0].status).toBe('ready');
    next.dispose();
  });
  // Unit / U05: a stalled remote refresh must not delay cached reads or durable local edits.
  // Offline-immediate-failure tests do not exercise an HTTP request that remains in flight.
  it('opens cached content and saves locally while startup refresh is still in flight', async () => {
    const data = fixture(); await data.initialize(); await data.seed('note.md', '# cached');
    const initial = new WorkbenchStore(data.host); await initial.initialize();
    const file = initial.files('notes')[0]; await initial.readText('notes', file); initial.dispose();
    let release!: () => void, entered!: () => void, hold = true;
    const gate = new Promise<void>(resolve => { release = resolve; }), observed = new Promise<void>(resolve => { entered = resolve; });
    const port: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (hold && operation === 'http') { hold = false; entered(); await gate; }
      return data.host.call<T>(operation, payload);
    } };
    const service = new LibraryService(port), startup = service.initialize();
    await observed; await service.ready();
    expect(await service.readText('notes', file)).toBe('# cached');
    await service.saveText('notes', file.path, '# new local edit', file.revision);
    expect(service.getSnapshot().pending).toHaveLength(1);
    release(); await startup;
    expect(await service.readText('notes', service.files('notes')[0])).toBe('# new local edit');
    service.dispose();
  });
  // Unit / U03,U04: real service commands preserve legacy notes/drafts after a move,
  // and expose deleted documents for CAS restore. Earlier conflicts tests never rename a file.
  it('keeps reading context across moves and restores a deleted document through its history', async () => {
    const data = fixture(); await data.initialize(); await data.seed('old.md', '# first');
    const store = new WorkbenchStore(data.host); await store.initialize(); const first = store.files('notes')[0];
    const oldFile = { ...first, documentId: undefined };
    const legacy = readerIdentity('notes', oldFile);
    const record: ReadingState = { version: 1, path: first.path, documentHash: first.hash, progress: { kind: 'markdown', location: 'scroll:100', progress: null, updatedAt: '2026-11-21T00:00:00Z' }, annotations: [], deleted: {} };
    await store.savePreference(legacy.draftKey, { text: '# unsaved', baseRevision: first.revision });
    await store.savePreference(legacy.recordKey, record);
    await store.move('notes', first.path, 'folder/moved.md', first.revision);
    await store.refresh();
    const moved = store.files('notes')[0];
    expect(moved.documentId).toBe(first.documentId);
    expect(resolveReference('old.md', 'index.md', store.files('notes'))?.path).toBe('folder/moved.md');
    const restored = await restoreReaderContext(store, 'notes', moved, store.files('notes'));
    expect(restored.draft?.text).toBe('# unsaved'); expect(restored.record?.progress?.location).toBe('scroll:100');
    await store.savePreference(readerIdentity('notes', moved).draftKey, null);
    expect((await restoreReaderContext(store, 'notes', moved, store.files('notes'))).draft).toBeNull();
    const removed = await data.callHttp(`/api/vaults/notes/file?path=folder%2Fmoved.md`, 'DELETE', undefined, { 'x-vault-base-revision': String(moved.revision) });
    const tombstone = JSON.parse(removed.body); await store.refresh();
    expect(store.getSnapshot().catalog.trash?.notes.map(file => file.path)).toEqual(['folder/moved.md']);
    expect(await store.readVersion('notes', (await store.history('notes', moved.path)).files.find(version => !version.deleted)!)).toBe('# first');
    await store.restore('notes', moved.path, first.revision, tombstone.revision);
    expect(store.getSnapshot().catalog.trash?.notes).toEqual([]);
    expect(await store.readText('notes', store.files('notes')[0])).toBe('# first');
    expect(await store.preference(legacy.recordKey, null)).toEqual(record);
    store.dispose();
  });
  // Unit / U02,U03: a view is disposable, its host queue is not. The old recreation case
  // cannot prove delivery after a client closes, or atomic receipt failure behavior.
  it('delivers after its view closes and retains the durable queue when a receipt transaction fails', async () => {
    const data = fixture(); await data.initialize(); await data.seed('note.md', '# base');
    let fail = false;
    const port: WorkbenchHost = { async call<T>(operation: string, raw?: unknown): Promise<T> {
      if (operation === 'info') return { namespace: 'fixture', atomic: true } as T;
      if (operation === 'commit') {
        if (fail) throw new Error('full disk');
        for (const entry of (raw as { entries: Array<{ key: string; value: string }> }).entries) data.local.set(entry.key, entry.value);
        return undefined as T;
      }
      return data.host.call<T>(operation, raw);
    } };
    const service = new LibraryService(port); await service.initialize();
    const listeners = new Set<(value: WorkbenchSnapshot) => void>();
    const stop = service.subscribe(() => { for (const listener of listeners) listener(service.getSnapshot()); });
    const proxy: WorkbenchHost = { async call<T>(_operation: string, payload?: unknown) { return await dispatchLibrary(service, payload) as T; } };
    const attach = (listener: (value: WorkbenchSnapshot) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
    const view = new LibraryClient(proxy, attach); await view.ready(); const file = view.files('notes')[0];
    data.setOffline(true); await view.saveText('notes', file.path, '# offline', file.revision); await service.refresh();
    view.dispose(); expect(listeners.size).toBe(0);
    data.setOffline(false); fail = true; await service.refresh();
    expect(service.getSnapshot().pending).toHaveLength(1);
    const recovery = new LibraryService(port); await recovery.ready();
    expect(recovery.getSnapshot().pending[0].text).toBe('# offline'); recovery.dispose();
    fail = false; await service.refresh();
    expect(service.getSnapshot().pending).toHaveLength(0);
    const reopened = new LibraryClient(proxy, attach); await reopened.ready(); data.setOffline(true);
    expect(await reopened.readText('notes', reopened.files('notes')[0])).toBe('# offline');
    reopened.dispose(); stop(); service.dispose();
  });
  // Unit / U03,U05: delayed scope discovery must not put preferences in an unscoped key,
  // nor let an early save replace the durable queue. Existing recreation tests initialize first.
  it('waits for local recovery before early edits without waiting for the network', async () => {
    const data = fixture(); await data.initialize();
    const old = new WorkbenchStore(data.host); await old.initialize(); data.setOffline(true);
    await old.saveText('notes', 'old.md', '# recovered', 0); await old.refresh(); old.dispose();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'info') await gate;
      return data.host.call<T>(operation, payload);
    } };
    const store = new WorkbenchStore(host);
    const preference = store.savePreference('layout', { columns: 2 });
    const edit = store.saveText('notes', 'new.md', '# new', 0);
    release(); await Promise.all([preference, edit]); await store.refresh();
    expect(store.getSnapshot().pending.map(item => item.path)).toEqual(['old.md', 'new.md']);
    expect(data.local.has('preference:layout')).toBe(false);
    expect(await store.preference('layout', null)).toEqual({ columns: 2 });
    const reopened = new WorkbenchStore(data.host); await reopened.initialize();
    expect(reopened.getSnapshot().pending.map(item => item.path)).toEqual(['old.md', 'new.md']);
    store.dispose(); reopened.dispose();
  });
  it('patches explicit fields while preserving unknown attributes, comments, body and object links', () => {
    const original = '---\ntype: task\n# retain this rationale\nstatus: todo\ncustom: {owner: me}\nprojects:\n  - "[[31_项目/同步]]"\n---\n\n# Action\n\nOriginal body';
    const changed = patchMarkdown(original, { status: 'done', completed: '2026-11-20' });
    expect(changed).toContain('# retain this rationale');
    expect(splitMarkdown(changed).body).toBe(splitMarkdown(original).body);
    expect(parseMetadata(splitMarkdown(changed).frontmatter)).toMatchObject({ custom: { owner: 'me' }, projects: ['[[31_项目/同步]]'], status: 'done', completed: '2026-11-20' });
    expect(parseMetadata(splitMarkdown(patchMarkdown('', { type: 'task', title: 'New' }, '# New')).frontmatter).title).toBe('New');
    expect(() => patchMarkdown('---\nstatus: [\n---\nkeep', { status: 'done' })).toThrow();
  });
  it('retains offline edits across store recreation and drains them after reconnecting', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('note.md', '# Original');
    const first = new WorkbenchStore(data.host); await first.initialize();
    const file = first.files('notes')[0];
    expect(await first.readText('notes', file)).toBe('# Original');
    data.setOffline(true);
    await first.saveText('notes', file.path, '# Offline edit', file.revision); await first.refresh(); first.dispose();
    const restored = new WorkbenchStore(data.host); await restored.initialize();
    expect(restored.getSnapshot().pending).toHaveLength(1);
    expect(await restored.readText('notes', restored.files('notes')[0])).toBe('# Offline edit');
    data.setOffline(false); await restored.refresh();
    expect(restored.getSnapshot().pending).toHaveLength(0);
    expect(await restored.readText('notes', restored.files('notes')[0])).toBe('# Offline edit');
    data.local.set('fixture:pending', '{broken draft');
    await expect(new WorkbenchStore(data.host).initialize()).rejects.toThrow('本机草稿格式有误');
    expect(data.local.get('fixture:pending')).toBe('{broken draft');

  });
  it('preserves the original and creates a readable conflict copy for a stale offline edit', async () => {
    const data = fixture(); await data.initialize(); await data.seed('note.md', '# Base');
    const store = new WorkbenchStore(data.host); await store.initialize(); const file = store.files('notes')[0];
    data.setOffline(true); await store.saveText('notes', file.path, '# Phone edit', file.revision); await store.refresh();
    await data.seed('note.md', '# Mac edit', file.revision);
    data.setOffline(false); await store.refresh();
    const files = store.files('notes'), conflict = files.find(file => file.path.includes('.sync-conflict-'))!;
    expect(await store.readText('notes', files.find(file => file.path === 'note.md')!)).toBe('# Mac edit');
    expect(await store.readText('notes', conflict)).toBe('# Phone edit');
    expect(store.getSnapshot().pending).toHaveLength(0);
  });
  // Unit / sync-conflict race: a same-client rapid follow-up save carrying the previous snapshot's
  // baseRevision after our own local write just succeeded must rebase onto our own accepted head
  // (no spurious .sync-conflict-* copy), while any real remote edit must still create a conflict copy.
  it('rebases stale-snapshot same-client follow-up saves without hiding real remote conflicts', async () => {
    const data = fixture(); await data.initialize(); await data.seed('test.canvas', '{"nodes":[],"edges":[]}');
    const store = new WorkbenchStore(data.host); await store.initialize();
    const initial = store.files('notes')[0];

    // 1. Save #1 advances rev N -> N+1; Save #2 arrives carrying stale rev N (e.g. delayed Renderer snapshot).
    await store.saveText('notes', initial.path, '{"nodes":[{"id":"a","type":"text","text":"v1","x":0,"y":0,"width":100,"height":80}],"edges":[]}', initial.revision);
    await store.refresh();
    const afterFirst = store.files('notes').find(f => f.path === initial.path)!;
    expect(afterFirst.revision).toBeGreaterThan(initial.revision);

    await store.saveText('notes', initial.path, '{"nodes":[{"id":"a","type":"text","text":"v2","x":20,"y":0,"width":100,"height":80}],"edges":[]}', initial.revision);
    await store.refresh();
    expect(store.files('notes').some(f => f.path.includes('.sync-conflict-'))).toBe(false);
    const afterSecond = store.files('notes').find(f => f.path === initial.path)!;
    expect(await store.readText('notes', afterSecond)).toContain('"v2"');

    // 2. Create-if-absent (baseRevision = 0) on an existing file MUST still conflict (never rebased).
    await store.saveText('notes', 'new-board.canvas', '{"nodes":[],"edges":[]}', 0);
    await store.refresh();
    await store.saveText('notes', 'new-board.canvas', '{"nodes":[{"id":"dup","type":"text","text":"dup","x":0,"y":0,"width":80,"height":40}],"edges":[]}', 0);
    await store.refresh();
    expect(store.files('notes').some(f => f.path.includes('new-board.sync-conflict-'))).toBe(true);

    // 3. Now another device edits test.canvas on the server: even a follow-up from our own old rev MUST conflict.
    await data.seed('test.canvas', '{"nodes":[{"id":"r","type":"text","text":"remote","x":0,"y":0,"width":100,"height":80}],"edges":[]}', afterSecond.revision);
    await store.saveText('notes', initial.path, '{"nodes":[{"id":"a","type":"text","text":"v3-local","x":40,"y":0,"width":100,"height":80}],"edges":[]}', afterFirst.revision);
    await store.refresh();
    const conflict = store.files('notes').find(f => f.path.includes('test.sync-conflict-'));
    expect(conflict).toBeDefined();
    expect(await store.readText('notes', store.files('notes').find(f => f.path === initial.path)!)).toContain('"remote"');
    expect(await store.readText('notes', conflict!)).toContain('"v3-local"');
    store.dispose();
  });

  // 测试价值
  // - 生产入口与可观察结果：CardRepository.createBoard/saveBoard → LibraryClient → dispatchLibrary →
  //   LibraryService → CloudVault；验证新建白板立即续写、多步快照滞后、409 队列合并及冲突副本再冲突命名。
  // - Bug／规则依据：白板频繁保存反复产生冲突副本与链式 `.sync-conflict-A.sync-conflict-B` 套娃副本回归修复。
  // - 现有覆盖缺口：既有单测只测了正版本号单步 rebase，未覆盖建板后 baseRevision=0 竞态、多步版本链、
  //   409 时同基准排队编辑雪崩及冲突副本二次冲突不叠后缀。
  // - 最小失败输入：延迟广播的 LibraryClient 建板后立刻 saveBoard；连续 2 步保存后再传 2 步前旧 revision；
  //   in-flight PUT 期间入队同基准编辑并遇远端 409；在已生成的冲突副本上再触发一次真实 409。
  // - tier：unit；纯内存 CloudVault + 真实 LibraryService/LibraryClient/CardRepository，无网络或真实等待。
  it('prevents new-board, multi-step, snowball, and chained whiteboard sync conflicts while keeping real conflicts intact', async () => {
    const data = fixture(); await data.initialize();

    // 1. New board edited through a delayed-broadcast LibraryClient (still seeing revision=0 + pending create edit)
    //    right after Main already flushed createBoard to rev > 0 must rebase via fromEditId with zero conflict copy.
    const service = new LibraryService(data.host);
    await service.initialize();
    const client = new LibraryClient(
      { call: (_op, payload) => dispatchLibrary(service, payload) as Promise<never> },
      () => () => {},
    );
    await client.initialize();
    const repo = new CardRepository(client, 'notes');
    const created = await repo.createBoard('test');
    expect(created.revision).toBe(0);
    // Main finishes uploading createBoard while Renderer has not yet received the debounced IPC broadcast.
    await service.refresh(true);
    expect(service.files('notes').find(f => f.path === created.path)!.revision).toBeGreaterThan(0);
    expect(client.files('notes').find(f => f.path === created.path)!.revision).toBe(0);

    await repo.saveBoard(created, {
      version: 1,
      items: [{ id: 'n1', kind: 'text', text: 'first edit after create', x: 10, y: 20, width: 160, height: 80 }],
      links: [],
    });
    await service.refresh(true);
    expect(service.files('notes').some(f => f.path.includes('.sync-conflict-'))).toBe(false);
    const savedBoard = service.files('notes').find(f => f.path === created.path)!;
    expect(await service.readText('notes', savedBoard)).toContain('first edit after create');

    // Bare create-if-absent (baseRevision=0 without fromEditId) on an existing board MUST still conflict.
    await service.saveText('notes', created.path, '{"nodes":[{"id":"dup","type":"text","text":"dup","x":0,"y":0,"width":80,"height":40}],"edges":[]}', 0);
    await service.refresh(true);
    const dupConflict = service.files('notes').find(f => f.path.includes('.sync-conflict-'));
    expect(dupConflict).toBeDefined();

    // 2. Multi-step local revision chain: advancing N -> N+1 -> N+2 still rebases a stale follow-up carrying rev N.
    await data.seed('whiteboards/chain.canvas', '{"nodes":[],"edges":[]}');
    await service.refresh(true);
    const chain0 = service.files('notes').find(f => f.path === 'whiteboards/chain.canvas')!;
    await service.saveText('notes', chain0.path, '{"nodes":[{"id":"c1","type":"text","text":"step1","x":0,"y":0,"width":100,"height":80}],"edges":[]}', chain0.revision);
    await service.refresh(true);
    const chain1 = service.files('notes').find(f => f.path === chain0.path)!;
    await service.saveText('notes', chain0.path, '{"nodes":[{"id":"c1","type":"text","text":"step2","x":10,"y":0,"width":100,"height":80}],"edges":[]}', chain1.revision);
    await service.refresh(true);
    await service.saveText('notes', chain0.path, '{"nodes":[{"id":"c1","type":"text","text":"step3-stale","x":20,"y":0,"width":100,"height":80}],"edges":[]}', chain0.revision);
    await service.refresh(true);
    expect(service.files('notes').filter(f => f.path.startsWith('whiteboards/chain.sync-conflict-'))).toHaveLength(0);
    expect(await service.readText('notes', service.files('notes').find(f => f.path === chain0.path)!)).toContain('step3-stale');

    // 3. Real 409 with two queued same-base edits folds into ONE conflict copy holding the newest text (no snowball),
    //    and a concurrent edit arriving during the conflict PUT is NOT lost.
    await data.seed('whiteboards/snowball.canvas', '{"nodes":[],"edges":[]}');
    let holdFirstPut: (() => void) | null = null;
    let firstPutStarted: (() => void) | null = null;
    const firstPutArrived = new Promise<void>(resolve => { firstPutStarted = resolve; });
    let holdConflictPut: (() => void) | null = null;
    let conflictPutStarted: (() => void) | null = null;
    const conflictPutArrived = new Promise<void>(resolve => { conflictPutStarted = resolve; });
    let holdFirst = true;
    let holdConflict = true;
    const gatedHost: WorkbenchHost = {
      async call<T>(operation: string, raw?: unknown): Promise<T> {
        const payload = raw as Record<string, unknown> | undefined;
        if (operation === 'http' && payload?.method === 'PUT' && typeof payload.path === 'string') {
          if (holdFirst && payload.path.includes('snowball.canvas')) {
            holdFirst = false;
            firstPutStarted?.();
            await new Promise<void>(resolve => { holdFirstPut = resolve; });
          } else if (holdConflict && payload.path.includes('snowball.sync-conflict-')) {
            holdConflict = false;
            conflictPutStarted?.();
            await new Promise<void>(resolve => { holdConflictPut = resolve; });
          }
        }
        return data.host.call<T>(operation, raw);
      },
    };
    const gated = new LibraryService(gatedHost);
    await gated.initialize();
    const snow0 = gated.files('notes').find(f => f.path === 'whiteboards/snowball.canvas')!;
    // E1 enters flight on base rev0.
    await gated.saveText('notes', snow0.path, '{"nodes":[{"id":"s","type":"text","text":"local-v1","x":0,"y":0,"width":100,"height":80}],"edges":[]}', snow0.revision);
    await firstPutArrived;
    // While E1 is in-flight, another device updates snowball.canvas AND user queues E2 (same base rev0).
    await data.seed(snow0.path, '{"nodes":[{"id":"r","type":"text","text":"remote-win","x":0,"y":0,"width":100,"height":80}],"edges":[]}', snow0.revision);
    await gated.saveText('notes', snow0.path, '{"nodes":[{"id":"s","type":"text","text":"local-v2-latest","x":10,"y":0,"width":100,"height":80}],"edges":[]}', snow0.revision);
    holdFirstPut!();
    await conflictPutArrived;
    // While the folded conflict PUT (uploading local-v2-latest) is in-flight, E3 arrives — must NOT be silently dropped.
    await gated.saveText('notes', snow0.path, '{"nodes":[{"id":"s","type":"text","text":"local-v3-during-conflict","x":20,"y":0,"width":100,"height":80}],"edges":[]}', snow0.revision);
    holdConflictPut!();
    await gated.refresh(true);
    const snowConflicts = gated.files('notes').filter(f => f.path.startsWith('whiteboards/snowball.sync-conflict-'));
    // E1 + E2 folded into 1 copy (local-v2-latest), and E3 (arrived mid-flight) was preserved as a separate copy rather than lost; E1's stale v1 was NOT duplicated.
    const snowBodies = await Promise.all(snowConflicts.map(f => gated.readText('notes', f)));
    expect(snowBodies.some(body => body.includes('local-v1'))).toBe(false);
    expect(snowBodies.some(body => body.includes('local-v2-latest'))).toBe(true);
    expect(snowBodies.some(body => body.includes('local-v3-during-conflict'))).toBe(true);

    // 4. Editing a conflict copy itself and hitting a real 409 must strip the old suffix instead of chaining `.sync-conflict-A.sync-conflict-B`.
    const firstConflict = snowConflicts[0];
    data.setOffline(true);
    await gated.saveText('notes', firstConflict.path, '{"nodes":[{"id":"x","type":"text","text":"conflict-local","x":0,"y":0,"width":100,"height":80}],"edges":[]}', firstConflict.revision);
    await gated.refresh(true);
    await data.seed(firstConflict.path, '{"nodes":[{"id":"x","type":"text","text":"conflict-remote","x":0,"y":0,"width":100,"height":80}],"edges":[]}', firstConflict.revision);
    data.setOffline(false);
    await gated.refresh(true);
    const allSnowConflicts = gated.files('notes').filter(f => f.path.includes('snowball.sync-conflict-'));
    expect(allSnowConflicts.length).toBeGreaterThan(snowConflicts.length);
    expect(allSnowConflicts.every(f => (f.path.match(/\.sync-conflict-/g) ?? []).length === 1)).toBe(true);

    client.dispose();
    service.dispose();
    gated.dispose();
  });
  it('shows explicitly scheduled actions today and reads multi-range attachments from cache offline', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('action.md', patchMarkdown('', { type: 'task', title: 'Scheduled', status: 'todo', priority: 'P2', scheduled_for: '2026-11-20', created: '2026-11-20', projects: [] }, '# Scheduled'));
    await data.seed('done.md', patchMarkdown('', { type: 'task', title: 'Finished', status: 'done', priority: 'P2', scheduled_for: '2026-11-20', projects: [] }, '# Finished'));
    const binary = Uint8Array.from({ length: 530_003 }, (_, i) => i % 251); await data.seed('book.pdf', binary);
    const store = new WorkbenchStore(data.host); await store.initialize();
    expect(currentActionTasks(indexedObjects(store.files('notes')).objects, '2026-11-20').map(task => task.title)).toEqual(['Scheduled']);
    const book = store.files('notes').find(file => file.path === 'book.pdf')!;
    expect(await store.readBytes('notes', book)).toEqual(binary);
    data.setOffline(true); expect(await store.readBytes('notes', book)).toEqual(binary);
    data.setOffline(false);
    let open = true, ranges = 0;
    const cancelHost: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'info') return { namespace: 'cancelled-reader' } as T;
      const result = await data.host.call<T>(operation, payload);
      if (operation === 'http' && (payload as { path: string }).path.includes('encoding=base64')) { ranges++; open = false; }
      return result;
    } };
    const cancelled = new WorkbenchStore(cancelHost); await cancelled.initialize();
    await expect(cancelled.readBytes('notes', book, () => open)).rejects.toMatchObject({ name: 'AbortError' });
    expect(ranges).toBe(1);

  });
  it('merges concurrent reading records through the production save queue', async () => {
    const data = fixture(); await data.initialize();
    const path = '90_系统/umeda/reading/book.json';
    const base: ReadingState = { version: 1, path: 'book.md', documentHash: null, annotations: [], deleted: {} };
    const initial = await data.seed(path, JSON.stringify(base)) as { revision: number };
    const store = new WorkbenchStore(data.host); await store.initialize();
    const local = { ...base, progress: { kind: 'markdown', location: 'scroll:100', progress: null, updatedAt: '2026-11-20T10:00:00Z' } };
    const remote = { ...base, deleted: { obsolete: '2026-11-20T09:00:00Z' } };
    data.setOffline(true); await store.saveText('notes', path, JSON.stringify(local), initial.revision); await store.refresh();
    await data.seed(path, JSON.stringify(remote), initial.revision); data.setOffline(false); await store.refresh();
    expect(store.getSnapshot().pending).toHaveLength(0); expect(store.getSnapshot().conflicts).toHaveLength(0);
    const saved = JSON.parse(await store.readText('notes', store.files('notes').find(file => file.path === path)!));
    expect(saved).toMatchObject({ progress: local.progress, deleted: remote.deleted });
    const current = store.files('notes').find(file => file.path === path)!;
    await data.seed(path, '{"version":2,"future":"preserve"}', current.revision); await store.refresh();
    await store.saveText('notes', path, JSON.stringify(local), store.files('notes').find(file => file.path === path)!.revision); await store.refresh();
    expect(await store.readText('notes', store.files('notes').find(file => file.path === path)!)).toBe('{"version":2,"future":"preserve"}');
    expect(store.getSnapshot().conflicts).toHaveLength(1);

  });
  // Unit: a no-change check used to serialize/rewrite the entire catalog; first load needed 40-row pages.
  it('loads a small catalog in one bounded request and does no cache writes or catalog replacement on an empty delta', async () => {
    const data = fixture(); await data.initialize(); for (let n = 0; n < 45; n++) await data.seed(`note-${n}.md`, '# note');
    let indexes = 0, writes = 0;
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'set') writes++;
      if (operation === 'http' && (payload as { path: string }).path.includes('/index?')) indexes++;
      return data.host.call<T>(operation, payload);
    } };
    const store = new WorkbenchStore(host); await store.initialize(); expect(store.files('notes')).toHaveLength(45); expect(indexes).toBe(1);
    const catalog = store.getSnapshot().catalog, before = writes; await store.refresh();
    expect(writes).toBe(before); expect(store.getSnapshot().catalog).toBe(catalog);
  });
  // Unit: a hint arriving after a response snapshot must cause a trailing read rather than be dropped.
  it('rechecks a late change hint during an in-flight refresh', async () => {
    const data = fixture(); await data.initialize(); await data.seed('first.md', '# first');
    let inject = false, store: WorkbenchStore;
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      const result = await data.host.call<T>(operation, payload);
      if (inject && operation === 'http' && (payload as { path: string }).path.includes('/index?')) {
        inject = false; await data.seed('late.md', '# late'); void store.refresh(true);
      }
      return result;
    } };
    store = new WorkbenchStore(host); await store.initialize(); inject = true; await store.refresh();
    expect(store.files('notes').map(file => file.path).sort()).toEqual(['first.md', 'late.md']);
  });
  // Unit: a server hint should refresh the foreground view before its minute timer, without leaving another watch behind.
  it('refreshes on a cloud revision hint and stops the live subscription on close', async () => {
    const data = fixture(); await data.initialize(); await data.seed('first.md', '# first');
    let enter!: () => void, watches = 0; const started = new Promise<void>(resolve => { enter = resolve; });
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      if (operation === 'http' && (payload as { path: string }).path.includes('/watch?')) { watches++; enter(); }
      return data.host.call<T>(operation, payload);
    } };
    const store = new WorkbenchStore(host); await store.initialize(); let stop = () => {};
    const updated = new Promise<void>(resolve => { const off = store.subscribe(() => { if (store.files('notes').some(file => file.path === 'late.md')) { stop(); off(); resolve(); } }); });
    stop = store.watch('notes'); await started; await data.seed('late.md', '# late'); await updated;
    expect(watches).toBe(1); store.dispose();
  });
  // Unit: upload acknowledgement and index download may be split by a network outage.
  it('persists accepted bytes and their metadata before clearing the local edit queue', async () => {
    const data = fixture(); await data.initialize(); await data.seed('note.md', '# old');
    let cut = false;
    const host: WorkbenchHost = { async call<T>(operation: string, payload?: unknown): Promise<T> {
      const result = await data.host.call<T>(operation, payload);
      if (cut && operation === 'http' && (payload as { method?: string }).method === 'PUT') data.setOffline(true);
      return result;
    } };
    const first = new WorkbenchStore(host); await first.initialize(); const file = first.files('notes')[0];
    cut = true; await first.saveText('notes', file.path, '# latest accepted', file.revision); await first.refresh(); first.dispose();
    const restored = new WorkbenchStore(host); await restored.initialize(); expect(restored.getSnapshot().pending).toHaveLength(0);
    expect(await restored.readText('notes', restored.files('notes')[0])).toBe('# latest accepted');
  });
  it('merges annotations by stable ID and keeps a deleted note deleted', () => {
    const annotation = (id: string, updatedAt: string) => ({ id, updatedAt, createdAt: updatedAt, text: id, note: '', sourcePath: 'book.md', documentPath: 'book.md', extractPath: 'marks.json', kind: 'markdown' as const, location: '', positionLabel: '', color: 'yellow' as const, anchor: { format: 'markdown' as const, quote: id } });
    const base: ReadingState = { version: 1, path: 'book.md', documentHash: null, annotations: [annotation('deleted', '2026-11-19')], deleted: {} };
    const local = { ...base, annotations: [annotation('phone', '2026-11-20'), ...base.annotations] };
    const remote = { ...base, annotations: [annotation('mac', '2026-11-20')], deleted: { deleted: '2026-11-20' } };
    const merged = JSON.parse(mergeReadingStates(JSON.stringify(local), JSON.stringify(remote))!);
    expect(merged.annotations.map((item: { id: string }) => item.id).sort()).toEqual(['mac', 'phone']);
    expect(merged.deleted.deleted).toBe('2026-11-20');
    expect(mergeReadingStates(JSON.stringify(local), '{"version":2}')).toBeNull();
  });
  // Same production scoper, new nested container-query input. Unscoped content
  // rules must not reach the rest of Desktop (architecture §界面隔离 / unit).
  it('scopes container-query contents without leaking into other Desktop pages', () => {
    const out = scopeWorkbenchCss('@container reader (max-width:640px) { .reader-panel { position:absolute; } }\n.reader-body { display:flex; }', '.kos-native');
    expect(out).toContain('@container reader (max-width:640px) { .kos-native .reader-panel { position:absolute; } }');
    expect(out).toContain('.kos-native .reader-body { display:flex; }');
  });
  it('keeps keyframe steps intact when scoping the stylesheet for Desktop', () => {
    // A nested at-rule used to end at its first inner brace, scoping later steps and leaking the rest.
    const out = scopeWorkbenchCss('@keyframes pulse { 0% { opacity: 0; } 50% { opacity: 1; } }\n.lamp { animation: pulse 1s; }', '.kos-native');
    expect(out).toContain('@keyframes pulse { 0% { opacity: 0; } 50% { opacity: 1; } }');
    expect(out).toContain('.kos-native .lamp { animation: pulse 1s; }');
  });
  // Unit: a release must reach the cloud through the real command boundary, preview before it
  // removes anything, refuse an empty scope, and leave the released revisions readable as
  // purged. Relay tests cover the route; nothing covered the command or the history the user sees.
  it('previews a cloud release through the library command and marks the versions it removed', async () => {
    const data = fixture(); await data.initialize();
    let clock = Date.now();
    const frozen = vi.spyOn(Date, 'now').mockImplementation(() => clock);
    try {
      const service = new LibraryService(data.host); await service.initialize();
      const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) {
        return await dispatchLibrary(service, input) as T;
      } }, listener => service.subscribe(() => listener(service.getSnapshot())));
      await client.ready();
      const first = await data.seed('note.md', '# one');
      const second = await data.seed('note.md', '# two', first.revision);
      await data.callHttp(`/api/vaults/notes/file?path=${encodeURIComponent('note.md')}`, 'DELETE', undefined, { 'x-vault-base-revision': String(second.revision) });
      await client.refresh();
      // The grace window protects objects uploaded moments ago, whatever the metadata says.
      clock += 20 * 60_000;
      const scope = { deletedDocuments: true, historyVersions: true, keepDays: 0 };
      expect(await client.purgeCloud('notes', { ...scope, dryRun: true })).toMatchObject({ dryRun: true, objects: 2, records: 2 });
      expect(data.blobs.size).toBe(2);
      expect(await client.purgeCloud('notes', { ...scope, dryRun: false })).toMatchObject({ dryRun: false, objects: 2, records: 2 });
      expect(data.blobs.size).toBe(0);
      const history = await client.history('notes', 'note.md');
      expect(history.files.filter(file => file.purged).map(file => file.revision).sort()).toEqual([first.revision, second.revision]);
      await expect(dispatchLibrary(service, { command: 'purgeCloud', args: { vaultId: 'notes', request: { dryRun: false, deletedDocuments: false, historyVersions: false, keepDays: 0 } } }))
        .rejects.toThrow('INVALID_LIBRARY_OPERATION');
      client.dispose(); service.dispose();
    } finally { frozen.mockRestore(); }
  });
});

/**
 * Production: dispatchLibrary → LibraryService.retireWorkDocuments against the real relay vault.
 * Gap: nothing covered retiring owner content; the gate is the only protection against deleting
 * a document the application-level work service does not hold.
 * Rule: kos-convergence 2026-12-13 (legacy work documents may be retired, never rewritten) and
 * protocol-compatibility (a delete is a tombstone, so history stays restorable).
 * Minimal inputs: one imported task, one project note without a work item, one item whose body
 * drifted after import. Tier: unit with the in-memory relay.
 */
describe('legacy work retirement', () => {
  const retire = (service: LibraryService, items: unknown[], apply: boolean) => dispatchLibrary(service, { command: 'retireWorkDocuments', args: { vaultId: 'notes', items, apply } }) as Promise<{
    result: { plan: { retire: Array<{ path: string; revision: number }>; keep: Array<{ path: string; reason: string }> }; retired: Array<{ path: string; revision: number; tombstoneRevision: number }>; failed: unknown[] };
  }>;
  it('retires only documents the work service holds verbatim and keeps them restorable', async () => {
    const data = fixture(); await data.initialize();
    const task = '---\ntype: task\ntitle: "示例"\n---\n# 任务：示例\n\n正文。\n';
    await data.seed('32_任务/示例.md', task);
    await data.seed('31_项目/示例项目/示例项目.md', '---\ntype: project\n---\n# 项目\n\n项目正文。\n');
    await data.seed('31_项目/示例项目/笔记.md', '# 笔记\n\n项目下的笔记。\n');
    await data.seed('cards/保留.md', '# 保留\n');
    const service = new LibraryService(data.host); await service.initialize();
    const items = [
      { id: 'w1', kind: 'task', title: '示例', description: '\n# 任务：示例\n\n正文。\n\n---\nKOS 导入来源：32_任务/示例.md\n' },
      { id: 'w2', kind: 'project', title: '示例项目', description: '# 项目\n\n项目正文。\n\n---\nKOS 导入来源：31_项目/示例项目/示例项目.md\n' },
    ];
    const paths = () => service.files('notes').map(file => file.path).sort();
    const planned = (await retire(service, items, false)).result;
    expect(planned.plan.retire.map(entry => entry.path).sort()).toEqual(['31_项目/示例项目/示例项目.md', '32_任务/示例.md']);
    expect(planned.plan.keep).toEqual([{ path: '31_项目/示例项目/笔记.md', reason: 'not_work_object' }]);
    expect(planned.retired).toEqual([]);
    expect(paths()).toEqual(['31_项目/示例项目/示例项目.md', '31_项目/示例项目/笔记.md', '32_任务/示例.md', 'cards/保留.md']);
    // The destructive primitive itself stays scoped to legacy work documents.
    await expect(service.deleteDocument('notes', 'cards/保留.md', service.files('notes').find(file => file.path === 'cards/保留.md')!.revision)).rejects.toThrow('INVALID_LIBRARY_PATH');
    const applied = (await retire(service, items, true)).result;
    expect(applied.failed).toEqual([]);
    expect(applied.retired.map(entry => entry.path).sort()).toEqual(['31_项目/示例项目/示例项目.md', '32_任务/示例.md']);
    expect(paths()).toEqual(['31_项目/示例项目/笔记.md', 'cards/保留.md']);
    const entry = applied.retired.find(item => item.path === '32_任务/示例.md')!;
    await dispatchLibrary(service, { command: 'restore', args: { vaultId: 'notes', path: entry.path, revision: entry.revision, baseRevision: entry.tombstoneRevision } });
    expect(await service.readText('notes', service.files('notes').find(file => file.path === entry.path)!)).toBe(task);
    service.dispose();
  });
  it('keeps a document whose work item no longer holds its body', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('32_任务/漂移.md', '---\ntype: task\n---\n# 任务：漂移\n\n导入之后在库里改过的正文。\n');
    const service = new LibraryService(data.host); await service.initialize();
    const result = (await retire(service, [{ id: 'w1', kind: 'task', title: '漂移', description: '# 任务：漂移\n\n导入时的旧正文。\n\n---\nKOS 导入来源：32_任务/漂移.md\n' }], true)).result;
    expect(result.plan.retire).toEqual([]);
    expect(result.plan.keep).toEqual([{ path: '32_任务/漂移.md', reason: 'body_not_preserved' }]);
    expect(result.retired).toEqual([]);
    expect(service.files('notes').map(file => file.path)).toEqual(['32_任务/漂移.md']);
    service.dispose();
  });
});

describe('whiteboard style persistence, snapping, and layout helpers', () => {
  it('round-trips Excalidraw-style node/edge attributes cleanly through JSON Canvas', () => {
    const nodeExtra = patchNodeStyle(undefined, { color: '5', strokeStyle: 'dashed', strokeWidth: 2, opacity: 80 });
    const edgeExtra = patchEdgeStyle({ fromSide: 'right', toSide: 'left' }, { color: '1', strokeStyle: 'dashed', strokeWidth: 2.5, edgeType: 'step', fromEnd: 'arrow', toEnd: 'arrow', opacity: 90 });
    const text = serializeCanvas({
      version: 1,
      items: [
        { id: 'a', kind: 'text', x: 0, y: 0, width: 200, height: 100, text: 'A', extra: nodeExtra },
        { id: 'b', kind: 'text', x: 320, y: 0, width: 200, height: 100, text: 'B' },
      ],
      links: [{ id: 'e1', from: 'a', to: 'b', label: '依赖', extra: edgeExtra }],
    });
    const parsed = parseCanvas(text);
    expect(readNodeStyle(parsed.items[0].extra)).toEqual({ color: '5', strokeStyle: 'dashed', strokeWidth: 2, opacity: 80 });
    expect(readEdgeStyle(parsed.links[0].extra)).toEqual({ color: '1', strokeStyle: 'dashed', strokeWidth: 2.5, edgeType: 'step', fromEnd: 'arrow', toEnd: 'arrow', opacity: 90 });
    expect(parsed.links[0].extra?.fromSide).toBe('right');
    // Resetting back to defaults strips style overrides while preserving non-style extra keys.
    expect(patchNodeStyle(parsed.items[0].extra, { color: undefined, strokeStyle: 'solid', strokeWidth: 1, opacity: 100 })).toBeUndefined();
    expect(patchEdgeStyle(parsed.links[0].extra, { color: undefined, strokeStyle: 'solid', strokeWidth: 1.5, edgeType: 'bezier', fromEnd: 'none', toEnd: 'arrow', opacity: 100 })).toEqual({ fromSide: 'right', toSide: 'left' });
  });

  it('snaps dragged nodes to sibling edges/centers and keeps sections behind cards when reordering layers', () => {
    const snapped = computeSnapGuides(
      { id: 'm', x: 104, y: 203, width: 200, height: 100 },
      [{ id: 's', x: 100, y: 200, width: 200, height: 100 }],
      6,
    );
    expect(snapped.x).toBe(100);
    expect(snapped.y).toBe(200);
    expect(snapped.guides).toHaveLength(2);

    const items: Placement[] = [
      { id: 'sec1', kind: 'section', x: 0, y: 0, width: 400, height: 300 },
      { id: 'c1', kind: 'text', x: 20, y: 40, width: 120, height: 80 },
      { id: 'c2', kind: 'text', x: 200, y: 120, width: 120, height: 80 },
    ];
    expect(reorderPlacement(items, 'c1', 'front').map(item => item.id)).toEqual(['sec1', 'c2', 'c1']);
    expect(reorderPlacement(items, 'sec1', 'front').map(item => item.id)).toEqual(['sec1', 'c1', 'c2']);
    const aligned = alignPlacements(items, ['c1', 'c2'], 'left');
    expect(aligned.find(item => item.id === 'c2')?.x).toBe(20);
  });
});

/**
 * Unit / Hybrid Spatial Whiteboard Engine (WhiteboardEngine, routing, align, codec).
 * Rule: JSON Canvas 1.0 round-trip compatibility, coalesced Undo/Redo history, obstacle-avoiding
 * connector routing, equal-spacing alignment guides, and rich KOS node promotion.
 * Gap: existing whiteboard helpers cover static ReactFlow style helpers, not the standalone spatial
 * engine's codec, history coalescing, obstacle routing, equal-gap snapping, or FSM quick-drop flows.
 * Minimal inputs: 2-3 synthetic SceneNodes in-memory with zero DOM/network. Tier: unit.
 */
describe('hybrid spatial whiteboard engine', () => {
  it('round-trips sticky, shape, pen, and locked nodes through JSON Canvas without losing unknown fields', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `id${seq++}` });
    engine.loadBoard(parseCanvas(JSON.stringify({
      nodes: [
        { id: 'c1', type: 'file', file: 'cards/a.md', x: 0, y: 0, width: 280, height: 200, umeda: { card: { id: 'card:a', path: 'cards/a.md' } }, customVendor: 42 },
        { id: 'ext-link', type: 'link', url: 'https://example.org', x: 500, y: 0, width: 200, height: 100 },
      ],
      edges: [],
    })));
    const stickyId = engine.addNode({ kind: 'sticky', position: { x: 400, y: 120 }, text: '灵感便签' });
    const shapeId = engine.addNode({ kind: 'shape', shapeKind: 'diamond', position: { x: 700, y: 120 }, text: '判断' });
    engine.updateNode(shapeId, { locked: true });
    engine.addEdge('c1', stickyId, 'right', 'left');

    const serialized = serializeCanvas(engine.toBoard());
    const reloaded = new WhiteboardEngine({ generateId: () => `r${seq++}` });
    reloaded.loadBoard(parseCanvas(serialized));

    expect(reloaded.getNode('c1')?.extra?.customVendor).toBe(42);
    expect(reloaded.getNode(stickyId)).toMatchObject({ kind: 'sticky', text: '灵感便签' });
    expect(reloaded.getNode(shapeId)).toMatchObject({ kind: 'shape', shapeKind: 'diamond', locked: true });
    expect(reloaded.getEdges()).toHaveLength(1);
    expect(reloaded.toBoard().canvas?.nodes).toHaveLength(1);
  });

  it('coalesces rapid text edits with the same mergeKey into one Undo step and preserves connected edges when promoting to a card', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `u${seq++}` });
    engine.loadBoard({ version: 1, items: [], links: [] });
    const a = engine.addNode({ kind: 'text', position: { x: 100, y: 100 }, text: '' });
    const b = engine.quickCreateFrom(a, 'right')!;

    engine.updateNode(b, { text: '第' }, { mergeKey: `text:${b}` });
    engine.updateNode(b, { text: '第一' }, { mergeKey: `text:${b}` });
    engine.updateNode(b, { text: '第一条想法' }, { mergeKey: `text:${b}` });
    expect(engine.getNode(b)?.text).toBe('第一条想法');

    // One undo reverts the entire coalesced typing burst back to empty string.
    expect(engine.undo()).toBe(true);
    expect(engine.getNode(b)?.text).toBe('');
    expect(engine.redo()).toBe(true);
    expect(engine.getNode(b)?.text).toBe('第一条想法');

    // Promoting the connected text node into a Knowledge Card preserves its incoming edge.
    engine.promoteNodeToCard(b, { id: 'card:promoted', path: 'cards/promoted.md' });
    expect(engine.getNode(b)).toMatchObject({ kind: 'card', card: { id: 'card:promoted', path: 'cards/promoted.md' } });
    expect(engine.getEdges().some(e => e.from === a && e.to === b)).toBe(true);
  });

  it('snaps to equal horizontal spacing with distance guides and routes orthogonal step edges around obstacles', () => {
    const snap = computeSnapAndDistanceGuides(
      { x: 523, y: 100, width: 120, height: 80 },
      [
        { x: 100, y: 100, width: 120, height: 80 },
        { x: 310, y: 100, width: 120, height: 80 }, // gap = 90 -> equal gap target x = 520
      ],
      6,
    );
    expect(snap.dx).toBe(-3);
    expect(snap.distanceGuides).toHaveLength(2);
    expect(snap.distanceGuides.every(g => g.gap === 90)).toBe(true);

    const fromNode = { id: 'a', kind: 'shape' as const, x: 0, y: 100, width: 120, height: 80, zIndex: 100, style: readNodeStyle() };
    const toNode = { id: 'b', kind: 'shape' as const, x: 400, y: 100, width: 120, height: 80, zIndex: 101, style: readNodeStyle() };
    const blocker = { x: 190, y: 60, width: 120, height: 160 };
    const routed = routeEdge(
      { id: 'e1', from: 'a', to: 'b', fromSide: 'right', toSide: 'left', style: { ...readEdgeStyle(), edgeType: 'step' } },
      fromNode,
      toNode,
      [blocker],
    );
    // The chosen orthogonal path must detour above or below the blocking card rather than cutting straight through y=140.
    expect(routed.points.some(p => p.y < blocker.y || p.y > blocker.y + blocker.height)).toBe(true);
    expect(hitTestRoutedEdge(routed, routed.points[1].x, routed.points[1].y, 6)).toBe(true);
  });

  it('opens semantic quick-drop menu when dragging a connector onto empty pane, and distributes / tidies nodes', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `f${seq++}` });
    engine.setViewSize(1200, 800);
    engine.loadBoard({ version: 1, items: [], links: [] });

    const n1 = engine.addNode({ kind: 'text', position: { x: 100, y: 120 }, width: 120, height: 80 });
    const n2 = engine.addNode({ kind: 'text', position: { x: 260, y: 120 }, width: 120, height: 80 });
    const n3 = engine.addNode({ kind: 'text', position: { x: 600, y: 120 }, width: 120, height: 80 });
    engine.selectNodes([n1, n2, n3]);
    engine.distributeSelected('horizontal');
    // Outer nodes stay fixed; middle node moves to exact equal gap between n1 and n3.
    const r1 = engine.getNode(n1)!, r2 = engine.getNode(n2)!, r3 = engine.getNode(n3)!;
    expect(r2.x - (r1.x + r1.width)).toBe(r3.x - (r2.x + r2.width));

    // Drag from Connect tool on n1 out to empty space -> opens semantic quickDrop prompt.
    engine.setToolMode('connect');
    engine.handlePointerDown({ screenX: r1.x + r1.width - 4, screenY: r1.y + 40, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: r1.x + 240, screenY: r1.y + 280, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: r1.x + 240, screenY: r1.y + 280 });
    expect(engine.getQuickDrop()).toMatchObject({ sourceId: n1 });
  });

  it('supports drag-to-create custom boxes, multi-select group resize, coalesced arrow nudge, and subgraph copy-paste', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `g${seq++}` });
    engine.setViewSize(1200, 800);
    engine.loadBoard({ version: 1, items: [], links: [] });

    // 1. Drag-to-create a custom-sized shape box.
    engine.setToolMode('shape');
    engine.handlePointerDown({ screenX: 100, screenY: 100, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: 340, screenY: 220, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    expect(engine.getBoxCreateDraft()?.rect).toEqual({ x: 100, y: 100, width: 240, height: 120 });
    engine.handlePointerUp({ screenX: 340, screenY: 220 });
    expect(engine.getToolMode()).toBe('select');
    const [s1] = [...engine.getSelectedNodeIds()];
    expect(engine.getNode(s1)).toMatchObject({ kind: 'shape', x: 100, y: 100, width: 240, height: 120 });
    engine.setEditingNode(null);

    // 2. Multi-select group resize scales both nodes proportionally.
    const s2 = engine.addNode({ kind: 'shape', position: { x: 520, y: 160 }, width: 240, height: 120 });
    engine.addEdge(s1, s2, 'right', 'left');
    engine.selectNodes([s1, s2]);
    const box = engine.getSelectionBounds()!;
    const seX = box.x + box.width;
    const seY = box.y + box.height;
    expect(engine.hitTest(seX, seY)).toEqual({ kind: 'resize-group', handle: 'se' });
    engine.handlePointerDown({ screenX: seX, screenY: seY, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: seX + 100, screenY: seY + 60, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: seX + 100, screenY: seY + 60 });
    expect(engine.getNode(s1)!.width).toBeGreaterThan(240);
    expect(engine.getNode(s2)!.height).toBeGreaterThan(120);

    // 3. Coalesced arrow-key nudging collapses into a single Undo step.
    const xBeforeNudge = engine.getNode(s1)!.x;
    engine.nudgeSelected(10, 0);
    engine.nudgeSelected(10, 0);
    engine.nudgeSelected(10, 0);
    expect(engine.getNode(s1)!.x).toBe(xBeforeNudge + 30);
    expect(engine.undo()).toBe(true);
    expect(engine.getNode(s1)!.x).toBe(xBeforeNudge);

    // 4. Copy & paste preserves internal edges between copied nodes.
    expect(engine.copySelected()).toBe(2);
    const pasted = engine.pasteClipboard();
    expect(pasted).toHaveLength(2);
    expect(engine.getEdges()).toHaveLength(2);
    expect(engine.getEdges().some(e => e.from === pasted[0] && e.to === pasted[1])).toBe(true);
  });

  it('reshapes selected step and bezier edges via draggable handles and round-trips waypoints through JSON Canvas', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `eh${seq++}` });
    engine.setViewSize(1200, 800);
    engine.loadBoard({ version: 1, items: [], links: [] });

    const a = engine.addNode({ kind: 'shape', position: { x: 160, y: 200 }, width: 120, height: 80 });
    const b = engine.addNode({ kind: 'shape', position: { x: 460, y: 200 }, width: 120, height: 80 });
    const edgeId = engine.addEdge(a, b, 'right', 'left')!;

    // 1. Orthogonal step edge: dragging center pill upward creates a 6-point U-bridge with 3 movable segment handles.
    engine.patchEdge(edgeId, { style: { edgeType: 'step' } });
    engine.selectEdge(edgeId);
    const initialRouted = engine.getRoutedEdges().get(edgeId)!;
    expect(initialRouted.handles).toHaveLength(1);
    const mid = initialRouted.handles[0].point;
    expect(engine.hitTest(mid.x, mid.y)).toMatchObject({ kind: 'edge-handle', edgeId });

    engine.handlePointerDown({ screenX: mid.x, screenY: mid.y, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: mid.x, screenY: mid.y - 70, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: mid.x, screenY: mid.y - 70 });

    const bridged = engine.getRoutedEdges().get(edgeId)!;
    expect(bridged.points).toHaveLength(6);
    expect(bridged.handles.map(h => h.orientation)).toEqual(['vertical', 'horizontal', 'vertical']);

    // Slide the left vertical leg to the right.
    const leftLeg = bridged.handles[0];
    const oldLegX = leftLeg.point.x;
    engine.handlePointerDown({ screenX: leftLeg.point.x, screenY: leftLeg.point.y, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: oldLegX + 25, screenY: leftLeg.point.y, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: oldLegX + 25, screenY: leftLeg.point.y });
    expect(engine.getRoutedEdges().get(edgeId)!.handles[0].point.x).toBe(Math.round(oldLegX + 25));

    // Waypoints round-trip through JSON Canvas serialization.
    const reloaded = new WhiteboardEngine({ generateId: () => `re${seq++}` });
    reloaded.loadBoard(parseCanvas(serializeCanvas(engine.toBoard())));
    expect(reloaded.getEdge(edgeId)?.waypoints).toHaveLength(4);

    // Resetting path restores auto-routing and supports Undo.
    engine.resetEdgePath(edgeId);
    expect(engine.getEdge(edgeId)?.waypoints).toBeUndefined();
    expect(engine.undo()).toBe(true);
    expect(engine.getEdge(edgeId)?.waypoints).toHaveLength(4);

    // 2. Bezier edge: dragging midpoint handle bends curve 1:1 and persists curveOffset.
    engine.patchEdge(edgeId, { style: { edgeType: 'bezier' } });
    const bezRouted = engine.getRoutedEdges().get(edgeId)!;
    const bezMid = bezRouted.handles[0].point;
    engine.handlePointerDown({ screenX: bezMid.x, screenY: bezMid.y, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: bezMid.x, screenY: bezMid.y - 60, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: bezMid.x, screenY: bezMid.y - 60 });
    expect(engine.getEdge(edgeId)?.curveOffset?.y).toBeLessThan(-50);
    expect(engine.getRoutedEdges().get(edgeId)!.labelPoint.y).toBeCloseTo(bezMid.y - 60, 0);
  });

  // Unit / UI regression: floating toolbar popovers (color/border/align) previously opened
  // downward whenever toolbar.y <= 0.56 * height, covering the selected card right below it.
  // Minimal inputs: upper-half card with toolbar above, top-edge card with tight headroom,
  // and bottom-toolbar card. Tier: unit.
  it('places floating toolbar popovers away from the selected card without overlap', () => {
    const stage = { width: 1200, height: 800 };
    const popSize = { width: 184, height: 168 };

    // 1. Card in upper half of viewport with toolbar above and enough headroom: opens above toolbar.
    const upperTarget = { left: 420, top: 280, right: 680, bottom: 500 };
    const upperBar = { left: 380, top: 214, right: 720, bottom: 254 };
    const upperTrigger = { left: 480, top: 218, right: 522, bottom: 250 };
    const upper = computePopoverPlacement({ stage, bar: upperBar, trigger: upperTrigger, popSize, placedAbove: true, targetRect: upperTarget });
    expect(upper.placement).toBe('above');
    expect(upper.top + popSize.height).toBeLessThanOrEqual(upperBar.top);

    // 2. Card very close to top edge (not enough headroom above toolbar): shifts beside card, never overlapping it.
    const topTarget = { left: 420, top: 130, right: 680, bottom: 350 };
    const topBar = { left: 380, top: 64, right: 720, bottom: 104 };
    const topTrigger = { left: 480, top: 68, right: 522, bottom: 100 };
    const beside = computePopoverPlacement({ stage, bar: topBar, trigger: topTrigger, popSize, placedAbove: true, targetRect: topTarget });
    expect(beside.placement === 'left' || beside.placement === 'right').toBe(true);
    const overlapsTopCard =
      beside.left < topTarget.right &&
      beside.left + popSize.width > topTarget.left &&
      beside.top < topTarget.bottom &&
      beside.top + popSize.height > topTarget.top;
    expect(overlapsTopCard).toBe(false);

    // 3. Toolbar below card: opens downward away from card.
    const bottomTarget = { left: 420, top: 40, right: 680, bottom: 240 };
    const bottomBar = { left: 380, top: 266, right: 720, bottom: 306 };
    const bottomTrigger = { left: 480, top: 270, right: 522, bottom: 302 };
    const below = computePopoverPlacement({ stage, bar: bottomBar, trigger: bottomTrigger, popSize, placedAbove: false, targetRect: bottomTarget });
    expect(below.placement).toBe('below');
    expect(below.top).toBeGreaterThanOrEqual(bottomBar.bottom);
  });

  // Unit / connector UX: verifies Feishu-style connect-mode midpoint snapping, off-center border
  // attachment + lossless JSON Canvas round-trip, auto-selection on completion, and quiet unselected hover.
  // Minimal inputs: two shapes in connect mode (midpoint + off-center drag) and one unselected hover. Tier: unit.
  it('snaps connect-tool ports to midpoints or border offsets, auto-selects created edges, and keeps unselected hover quiet', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `cp${seq++}` });
    engine.setViewSize(1200, 800);
    engine.loadBoard({ version: 1, items: [], links: [] });

    const a = engine.addNode({ kind: 'shape', position: { x: 200, y: 200 }, width: 160, height: 80 });
    const b = engine.addNode({ kind: 'shape', position: { x: 520, y: 200 }, width: 160, height: 80 });

    // 1. Quiet unselected hover in select mode: hovering an unselected node does NOT expose quick-create anchors.
    engine.clearSelection();
    engine.handlePointerMove({ screenX: 200, screenY: 200, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    expect(engine.hitTest(200, 256).kind).not.toBe('quick-anchor');

    // Selecting the node exposes its 4 quick-create anchors.
    engine.selectNodes([a]);
    expect(engine.hitTest(200, 256)).toEqual({ kind: 'quick-anchor', nodeId: a, side: 'bottom' });

    // 2. Connect mode: hovering near bottom midpoint snaps magnetically (`snappedMidpoint: true`).
    engine.setToolMode('connect');
    engine.handlePointerMove({ screenX: 204, screenY: 240, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    expect(engine.getConnectHoverPort()).toMatchObject({ nodeId: a, side: 'bottom', ratio: 0.5, snappedMidpoint: true });

    // Hovering along bottom border away from midpoint slides an off-center border port (`snappedMidpoint: false`).
    engine.handlePointerMove({ screenX: 156, screenY: 240, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    const offCenter = engine.getConnectHoverPort()!;
    expect(offCenter.nodeId).toBe(a);
    expect(offCenter.side).toBe('bottom');
    expect(offCenter.snappedMidpoint).toBe(false);
    expect(offCenter.ratio).toBeLessThan(0.35);

    // Drag from off-center bottom port of A to snapped top midpoint of B.
    engine.handlePointerDown({ screenX: 156, screenY: 240, button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: 520, screenY: 160, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    expect(engine.getConnectDraft()).toMatchObject({ targetId: b, targetSide: 'top', targetSnappedMidpoint: true });
    engine.handlePointerUp({ screenX: 520, screenY: 160 });

    // Auto-switches back to select tool and selects the newly created edge.
    expect(engine.getToolMode()).toBe('select');
    const createdEdgeId = engine.getSelectedEdgeId();
    expect(createdEdgeId).not.toBeNull();
    const edge = engine.getEdge(createdEdgeId!)!;
    expect(edge.fromSide).toBe('bottom');
    expect(edge.toSide).toBe('top');
    expect(edge.fromAnchor).toBeCloseTo(offCenter.ratio, 2);
    expect(edge.toAnchor).toBeUndefined();

    // Off-center border anchor persists losslessly through JSON Canvas serialization.
    const reloaded = new WhiteboardEngine({ generateId: () => `re${seq++}` });
    reloaded.loadBoard(parseCanvas(serializeCanvas(engine.toBoard())));
    expect(reloaded.getEdge(createdEdgeId!)?.fromAnchor).toBeCloseTo(offCenter.ratio, 2);
  });

  // Unit / P0+P1+P2 polish: verifies Shift aspect-ratio corner resize, cursor-following placement ghost,
  // multi-select batch lock toggle, and in-canvas search across cards, text, and edge labels. Tier: unit.
  it('supports Shift aspect-ratio resize, placement preview ghost, batch lock, and in-canvas element search', () => {
    let seq = 1;
    const engine = new WhiteboardEngine({ generateId: () => `pl${seq++}` });
    engine.setViewSize(1200, 800);
    engine.loadBoard({ version: 1, items: [], links: [] });

    // 1. Shift corner resize locks aspect ratio (2:1 shape stays 2:1).
    const s1 = engine.addNode({ kind: 'shape', position: { x: 200, y: 200 }, width: 200, height: 100, text: '登录流程' });
    const s2 = engine.addNode({ kind: 'sticky', position: { x: 520, y: 200 }, width: 200, height: 160, text: '关键假设' });
    const e1 = engine.addEdge(s1, s2, 'right', 'left')!;
    engine.patchEdge(e1, { label: '触发审批' });

    engine.selectNodes([s1]);
    const seX = 300, seY = 250;
    engine.handlePointerDown({ screenX: seX, screenY: seY, button: 0, shiftKey: true, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerMove({ screenX: seX + 100, screenY: seY + 10, shiftKey: true, altKey: false, metaKey: false, ctrlKey: false });
    engine.handlePointerUp({ screenX: seX + 100, screenY: seY + 10 });
    const resized = engine.getNode(s1)!;
    expect(resized.width / resized.height).toBeCloseTo(2, 1);

    // 2. Armed box-creation tool tracks cursor with a placement preview ghost.
    engine.setToolMode('text');
    engine.handlePointerMove({ screenX: 400, screenY: 320, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    const ghost = engine.getPlacementPreview();
    expect(ghost?.kind).toBe('text');
    expect(ghost!.rect.x + ghost!.rect.width / 2).toBeCloseTo(400, 0);
    engine.clearPointerHover();
    expect(engine.getPlacementPreview()).toBeNull();

    // 3. Batch lock locks all if any unlocked, then unlocks all on second toggle.
    expect(engine.toggleLockNodes([s1, s2])).toBe(true);
    expect(engine.getNode(s1)?.locked).toBe(true);
    expect(engine.getNode(s2)?.locked).toBe(true);
    expect(engine.toggleLockNodes([s1, s2])).toBe(false);
    expect(engine.getNode(s1)?.locked).toBe(false);

    // 4. Canvas search finds matching nodes and edge labels.
    expect(searchBoardElements('登录', engine.getNodes(), engine.getEdges(), []).map(m => m.id)).toEqual([s1]);
    expect(searchBoardElements('审批', engine.getNodes(), engine.getEdges(), []).map(m => `${m.kind}:${m.id}`)).toEqual([`edge:${e1}`]);
  });

  // Unit / KOS convergence 2026-12-24: capture() writes cards under cards/ instead of 10_收件箱/,
  // and planLegacyConvergence separates identity-preserving moves from recoverable trash while
  // never touching 90_系统/umeda/, pending edits, target conflicts, or unmatched unpacked EPUBs.
  it('writes capture notes into cards/ and plans safe reversible legacy folder convergence', async () => {
    const data = fixture(); await data.initialize();
    const service = new LibraryService(data.host); await service.initialize();
    try {
      const createdPath = await service.capture('notes', '灵感速记', '正文内容');
      expect(createdPath).toMatch(/^cards\/.+\.md$/);
      const savedFile = service.files('notes').find(f => f.path === createdPath)!;
      const parsed = splitMarkdown(await service.readText('notes', savedFile));
      expect(parseMetadata(parsed.frontmatter)).toMatchObject({ type: 'card', title: '灵感速记', generated_by: 'human' });
      expect(parsed.body).toContain('正文内容');
    } finally { service.dispose(); }

    const doc = (path: string, extra: Partial<import('@umeda/device-link').VaultSummary> = {}): import('@umeda/device-link').VaultSummary => ({
      path, revision: 2, hash: 'a'.repeat(64), size: 10, modifiedAt: 1, deleted: false,
      documentId: `doc:${path}`, frontmatter: '', excerpt: '', ...extra,
    });
    const plan = planLegacyConvergence({
      pendingPaths: ['22_知识库/pending.md'],
      files: [
        doc('90_系统/umeda/bookshelf.json'),
        doc('90_系统/evals/README.md'),
        doc('AGENTS.md'),
        doc('00_工作台/今日工作台.md', { frontmatter: 'type: dashboard' }),
        doc('00_工作台/手写笔记.md', { frontmatter: 'type: note' }),
        doc('10_收件箱/web-abc.md'),
        doc('11_原材料/书籍/好书.pdf'),
        doc('11_原材料/书籍/某书.pdf的替身'),
        doc('11_原材料/书籍/已入库书.epub/content.opf'),
        doc('书籍/已入库书 (作者).epub'),
        doc('11_原材料/书籍/未入库书.epub/content.opf'),
        doc('20_处理区/摘录/ch01.md'),
        doc('22_知识库/AI/vlm.md'),
        doc('22_知识库/pending.md'),
        doc('31_项目/文章.md'),
        doc('cards/AI/conflict.md'),
        doc('22_知识库/AI/conflict.md'),
        doc('test/iPad.md', { frontmatter: 'tags: [umeda-acceptance]' }),
      ],
    });
    expect(plan.moves.map(m => `${m.from} -> ${m.to}`)).toEqual([
      '00_工作台/手写笔记.md -> materials/工作台/手写笔记.md',
      '10_收件箱/web-abc.md -> materials/web-abc.md',
      '11_原材料/书籍/好书.pdf -> 书籍/好书.pdf',
      '11_原材料/书籍/未入库书.epub/content.opf -> materials/书籍/未入库书.epub/content.opf',
      '20_处理区/摘录/ch01.md -> materials/摘录/ch01.md',
      '22_知识库/AI/vlm.md -> cards/AI/vlm.md',
      '31_项目/文章.md -> cards/项目资料/文章.md',
    ]);
    expect(plan.trashes.map(t => `${t.path}:${t.reason}`)).toEqual([
      '00_工作台/今日工作台.md:legacy_auto_dashboard',
      '11_原材料/书籍/已入库书.epub/content.opf:unpacked_epub_duplicate',
      '11_原材料/书籍/某书.pdf的替身:broken_finder_alias',
      '90_系统/evals/README.md:legacy_system_doc',
      'AGENTS.md:legacy_framework_doc',
      'test/iPad.md:acceptance_fixture',
    ]);
    expect(plan.skipped).toEqual([
      expect.objectContaining({ path: '22_知识库/AI/conflict.md', reason: 'target_conflict' }),
      expect.objectContaining({ path: '22_知识库/pending.md', reason: 'pending_change' }),
    ]);
  });
});
