// @vitest-environment jsdom
/** Unit: production DocumentReader / KnowledgeApp, with in-memory I/O and a deferred adapter.
 * Bug: the iPad reader went blank before bytes/rendering completed; retry only cleared an error.
 * The review view withheld all results and restarted on unrelated download snapshots.
 * Gap: workbench.test.ts exercises services, not DOM loading/recovery lifecycles.
 * Minimal inputs: one delayed/failed document, a late mount, or two AI cards with one failed read.
 * Separate file because the existing service tests run in Node, without a DOM. No real waits/network.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel, WorkbenchSnapshot } from '../library/model';
import type { ReaderAdapterHandle, ReaderAdapterMount } from '../reader/model';
import { summaryFromText } from '../documents';
import { setLocale } from '../messages';
import { DocumentReader } from '../ui/DocumentReader';
import { KnowledgeApp } from '../ui/KnowledgeApp';
import { BookshelfApp } from '../ui/BookshelfApp';

const reader = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock('../reader/load', () => ({ loadReaders: async () => ({
  PdfReaderAdapter: class { mount(input: unknown) { return reader.mount(input); } },
  EpubReaderAdapter: class { mount(input: unknown) { return reader.mount(input); } },
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const file = (path: string, text = ''): VaultSummary => summaryFromText({ path, revision: 1, hash: 'hash', size: 10, modifiedAt: 1, deleted: false, frontmatter: '', excerpt: '' }, text);
let container: HTMLDivElement, root: Root;
let snapshot: WorkbenchSnapshot, listeners: Set<() => void>, files: VaultSummary[], store: LibraryModel;
const adapterHandle = (): ReaderAdapterHandle => ({
  previous: async () => {}, next: async () => {}, goTo: async () => {}, search: async () => [],
  setAnnotations: async () => {}, getContext: async () => ({ text: '', location: '', positionLabel: '' }), close: vi.fn(),
});
beforeEach(() => {
  vi.useFakeTimers(); setLocale('zh-CN');
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'mobile', theme: 'light', locale: 'zh-CN' };
  files = []; listeners = new Set();
  snapshot = { catalog: { vaults: [{ id: 'notes', name: 'Notes' }], files: {}, cursors: {}, updatedAt: 1 }, pending: [], loading: false, offline: false, error: null, conflicts: [], progress: 0 } as WorkbenchSnapshot;
  store = {
    host: { call: vi.fn(async () => undefined) }, initialize: async () => {}, refresh: vi.fn(async () => {}),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    getSnapshot: () => snapshot, files: () => files, preference: async (_key: string, fallback: unknown) => fallback,
    savePreference: vi.fn(async () => {}), saveText: vi.fn(async () => {}), readText: vi.fn(async () => '# 正文'),
    readBytes: vi.fn(async () => new Uint8Array([1])),
  } as unknown as LibraryModel;
  reader.mount.mockReset().mockImplementation(async (input: ReaderAdapterMount) => { input.container.textContent = '首屏正文'; return adapterHandle(); });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); delete window.__UMEDA_BOOT__; });
const openReader = async (document: VaultSummary) => {
  files = [document];
  await act(async () => root.render(createElement(DocumentReader, { store, vaultId: 'notes', file: document, files, startEditing: false, embedded: true, onClose: vi.fn(), onOpen: vi.fn(), notice: vi.fn() })));
};
const click = async (label: string) => {
  const button = [...container.querySelectorAll('button')].find(node => node.textContent === label);
  expect(button, label).toBeDefined(); await act(async () => button!.click());
};
const fill = async (label: string, value: string) => {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  expect(input, label).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

/** Unit / DESIGN §1: plain summaries and bounded tag disclosure must not alter source/search.
 * Existing tests only covered loading/review recovery. Minimal failures: a Markdown link,
 * thirteen tags with a selected tag outside the next query, and one book without a cover.
 * Production entry is KnowledgeApp / BookshelfApp; no source scanning or real network.
 */
it('shows plain card summaries, keeps useful link labels and leaves source text untouched', async () => {
  const source = '# 阅读笔记\n\n**核心观点**：参考 [文档](https://example.com/a?very=long)，以及 https://example.org/a/long/path?token=visible 。\n\n[[notes/原资料|来源资料]]';
  files = [file('阅读笔记.md', source)];
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));
  const summary = container.querySelector('.knowledge-card-open .search-snippet')!.textContent;
  expect(summary).toContain('核心观点：参考 文档');
  expect(summary).toContain('example.org…');
  expect(summary).toContain('来源资料');
  expect(summary).not.toMatch(/\*\*|https:\/\/|\[\[|阅读笔记/);
  expect(files[0].excerpt).toBe(source);
  expect(store.readText).not.toHaveBeenCalled();
  await fill('搜索名称和已索引正文', 'token=visible');
  expect(container.querySelectorAll('.knowledge-card-open')).toHaveLength(1);
});

it('discloses tags in batches and keeps the selected filter visible during tag searches', async () => {
  files = Array.from({ length: 13 }, (_, index) => file(`card-${index}.md`, `---\ntitle: 卡片 ${index}\ntags: [标签${String(index).padStart(2, '0')}]\n---\n内容 ${index}`));
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'tagsView' })));
  expect(container.querySelectorAll('.knowledge-tags-options button')).toHaveLength(12);
  await click('加载更多标签');
  expect(document.activeElement?.textContent).toBe('标签12');
  await click('标签12');
  expect(container.querySelectorAll('.knowledge-card-open')).toHaveLength(1);
  expect(document.activeElement?.textContent).toBe('标签12');
  await fill('搜索标签', '标签12');
  expect(container.textContent).not.toContain('没有匹配的标签');
  await fill('搜索标签', '标签00');
  expect(container.querySelector('.knowledge-tags-selection [aria-pressed="true"]')?.textContent).toBe('标签12');
  expect(container.querySelectorAll('.knowledge-tags-options button')).toHaveLength(1);
  expect(container.querySelector('.knowledge-card-open')?.textContent).toContain('卡片 12');
  await fill('搜索标签', '不存在的标签');
  expect(container.textContent).toContain('没有匹配的标签');
  await click('清除标签搜索');
  expect(document.activeElement?.getAttribute('aria-label')).toBe('搜索标签');
  await click('全部');
  expect(container.querySelectorAll('.knowledge-card-open')).toHaveLength(13);
  expect(store.readText).not.toHaveBeenCalled();
});

// Unit / KOS navigation: a moved clip still appears in the inbox, an old import
// stays visible, and storage format is not a card type. No document reads needed.
it('shows captured and legacy materials in a first-level inbox without exposing file paths', async () => {
  files = [file('moved/a.md', '---\ntitle: Web article\nclip_kind: link\nsource_url: https://example.org/a\ncaptured_at: "2026-12-10T01:00:00Z"\n---\n'),
    file('10_收件箱/old.md', '# Old import'), file('10_收件箱/2026-12-01-idea-12345678.md', '# Private idea'), file('Book.pdf')];
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));
  const options = Array.from(container.querySelectorAll('select[aria-label="类型"] option'), node => node.textContent);
  expect(options).toEqual(['全部', '资料', '笔记', '摘录']);
  expect(container.querySelector('.knowledge-main')?.textContent).toContain('Book.pdf');
  await click('收件箱');
  const list = container.querySelector('.knowledge-main')?.textContent;
  expect(list).toContain('Web article'); expect(list).toContain('example.org'); expect(list).toContain('Old import');
  expect(list).not.toMatch(/10_收件箱|moved\/|Private idea|Book.pdf/);
  expect(store.readText).not.toHaveBeenCalled();
});

it('keeps a missing-cover book title in one place without downloading cover bytes', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  files = [file('缺少封面的长标题.pdf')];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, files: { notes: files } } };
  Object.assign(store, { readBookshelf: async () => ({ tabs: [], memberships: {}, unavailableVaultIds: [] }) });
  await act(async () => root.render(createElement(BookshelfApp, { store })));
  const book = container.querySelector('.bookshelf-open')!;
  expect(book.textContent!.match(/缺少封面的长标题/g)).toHaveLength(1);
  expect(book.textContent).toContain('尚无阅读记录');
  expect(store.readBytes).not.toHaveBeenCalled();
});

it('describes continuing a book from its saved reading record without fetching book content', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  const book = file('继续阅读.pdf'); files = [book];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, files: { notes: files } } };
  Object.assign(store, {
    readBookshelf: async () => ({ tabs: [], memberships: {}, unavailableVaultIds: [] }),
    preference: async (key: string, fallback: unknown) => key.startsWith('reading:') ? {
      version: 1, path: book.path, documentHash: book.hash, annotations: [],
      progress: { kind: 'pdf', location: 'page:2', progress: 0.35, updatedAt: '2026-12-06T00:00:00Z' },
    } : fallback,
  });
  await act(async () => root.render(createElement(BookshelfApp, { store })));
  const button = container.querySelector('.bookshelf-open')!;
  expect(button.getAttribute('aria-label')).toContain('继续阅读');
  const description = document.getElementById(button.getAttribute('aria-describedby')!);
  expect(description?.textContent).toContain('继续阅读');
  expect(description?.textContent).toContain('35%');
  expect(store.readBytes).not.toHaveBeenCalled();
});

it('keeps code and emoji intact while suppressing executable markup in card summaries', async () => {
  files = [file('code.md', '---\ntitle: Code\n---\n```js\nconst x = 1 < 2;\n```\n\n<script>unwanted()</script>\n\n&copy; 👩🏽‍💻 [指南](https://example.com/doc)\n\n![图示](https://example.com/image.png)')];
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));
  const summary = container.querySelector('.knowledge-card-open .search-snippet')!;
  expect(summary.textContent).toContain('const x = 1 < 2;');
  expect(summary.textContent).toContain('© 👩🏽‍💻 指南');
  expect(summary.textContent).not.toContain('unwanted');
  expect(summary.textContent).toContain('图示');
  expect(summary.querySelector('script,a,img')).toBeNull();
  expect(store.readBytes).not.toHaveBeenCalled();
});

it('keeps a named loading state through byte retrieval and first rendering, with a slow-load explanation', async () => {
  const bytes = deferred<Uint8Array>(), mount = deferred<ReaderAdapterHandle>();
  vi.mocked(store.readBytes).mockReturnValue(bytes.promise); reader.mount.mockReturnValue(mount.promise);
  await openReader(file('长标题阅读资料.pdf'));
  expect(container.textContent).toContain('正在读取文档…');
  await act(async () => vi.advanceTimersByTime(15_000));
  expect(container.textContent).toContain('仍在打开文档');
  await act(async () => bytes.resolve(new Uint8Array([1])));
  expect(container.textContent).toContain('正在呈现正文…');
  const input = reader.mount.mock.calls[0][0] as ReaderAdapterMount;
  await act(async () => { input.container.textContent = '首屏正文'; mount.resolve(adapterHandle()); });
  expect(container.textContent).toContain('首屏正文');
  expect(container.textContent).not.toContain('正在呈现正文…');
  expect(container.querySelectorAll('[aria-label="返回"]')).toHaveLength(1);
  expect(container.querySelectorAll('[aria-label="关闭"]')).toHaveLength(0);
});

it('really rereads a failed binary document without reloading its reading context', async () => {
  vi.mocked(store.readBytes).mockRejectedValueOnce(new Error('OFFLINE'));
  await openReader(file('book.pdf'));
  expect(container.textContent).toContain('暂时无法读取内容');
  await click('重新读取');
  expect(container.textContent).toContain('首屏正文');
  expect(store.readBytes).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('retries the initial text read, not just adapter rendering', async () => {
  vi.mocked(store.readText).mockRejectedValueOnce(new Error('OFFLINE')).mockResolvedValue('# 恢复后的正文');
  await openReader(file('note.md'));
  await click('重新读取');
  expect(container.textContent).toContain('恢复后的正文');
  expect(store.readText).toHaveBeenCalledTimes(2);
});

it('closes a late adapter after the reader leaves, without publishing its contents', async () => {
  const mount = deferred<ReaderAdapterHandle>(); reader.mount.mockReturnValue(mount.promise);
  await openReader(file('late.pdf'));
  await act(async () => root.render(null));
  const late = adapterHandle();
  await act(async () => mount.resolve(late));
  expect(late.close).toHaveBeenCalledTimes(1); expect(container.textContent).toBe('');
});

it('shows review results incrementally, ignores download-only changes and retries only unread cards', async () => {
  const first = '---\ngenerated_by: ai\ntitle: 第一项\n---\n已读内容', second = '---\ngenerated_by: ai\ntitle: 第二项\n---\n延迟内容';
  files = [file('first.md', first), file('second.md', second)];
  const delayed = deferred<string>();
  vi.mocked(store.readText).mockImplementation(async (_vaultId, document) => document.path === 'first.md' ? first : delayed.promise);
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'reviewQueue' })));
  expect(container.querySelector('.knowledge-card-open')?.textContent).toContain('第一项');
  expect(container.textContent).toContain('正在检查待审阅内容…');
  expect(container.textContent).not.toContain('没有待审核的 AI 内容');
  await act(async () => { snapshot = { ...snapshot, progress: 0.5 }; listeners.forEach(listener => listener()); });
  expect(store.readText).toHaveBeenCalledTimes(2);
  await act(async () => delayed.reject(new Error('OFFLINE')));
  expect(container.textContent).toContain('1 项内容暂时无法检查');
  expect(container.querySelector('.knowledge-card-open')?.textContent).toContain('第一项');
  vi.mocked(store.readText).mockImplementation(async (_vaultId, document) => document.path === 'first.md' ? first : second);
  await click('重新读取');
  expect(container.querySelectorAll('.knowledge-card-open')).toHaveLength(2);
  expect(store.readText).toHaveBeenCalledTimes(3);
  expect(container.textContent).not.toContain('暂时无法检查');
});
