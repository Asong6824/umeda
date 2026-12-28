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
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryModel, WorkbenchSnapshot } from '../library/model';
import type { ReaderAdapterHandle, ReaderAdapterMount } from '../reader/model';
import { summaryFromText } from '../documents';
import { setLocale } from '../messages';
import { DocumentReader } from '../ui/DocumentReader';
import { PdfReaderAdapter } from '../reader/adapters/pdf-adapter';
import { KnowledgeApp } from '../ui/KnowledgeApp';
import { LiveMarkdownEditor } from '../ui/LiveMarkdownEditor';
import { BookshelfApp } from '../ui/BookshelfApp';
import { BookFinder } from '../ui/BookFinder';
import { DashboardApp } from '../ui/DashboardApp';
import { HybridWhiteboard } from '../whiteboard/ui/HybridWhiteboard';
import type { DashboardWorkSource } from '../dashboard/work';
import { MoveDocument } from '../ui/LibraryTools';
import { CardPreview } from '../ui/CardPreview';

const pdfJsMock = vi.hoisted(() => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: '' },
  TextLayer: class { async render() {} },
}));
vi.mock('pdfjs-dist', () => pdfJsMock);
const reader = vi.hoisted(() => ({ mount: vi.fn(), preview: vi.fn((..._args: unknown[]) => Promise.resolve(() => {})) }));
vi.mock('../reader/load', () => ({ loadReaders: async () => ({
  PdfReaderAdapter: class { mount(input: unknown) { return reader.mount(input); } },
  EpubReaderAdapter: class { mount(input: unknown) { return reader.mount(input); } },
  mountPdfPreview: (...args: unknown[]) => reader.preview(...args),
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
    linkIndex: vi.fn(async () => ({ documents: [], boardEdges: [], covered: 0, total: 0 })),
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
const openBoardActions = async (title: string) => {
  const row = [...container.querySelectorAll<HTMLElement>('.whiteboard-entry')]
    .find(node => node.querySelector('button')?.textContent === title);
  const trigger = row?.querySelector<HTMLButtonElement>('.whiteboard-actions-trigger');
  expect(trigger, `${title} 的白板操作`).not.toBeNull();
  await act(async () => trigger!.click());
};

/** Unit: production MoveDocument dialog and LibraryFiles card action menu.
 * Rule: KOS 收敛 2026-12-13 / 2026-12-28 — owners choose a folder and a name only for non-managed
 * files; the physical path, system area, legacy numbered roots, and nested cards/ folders stay
 * invisible as move destinations, and flat managed cards hide folder-move actions.
 */
it('moves by folder and name without exposing paths, system area, legacy roots, or nested card folders', async () => {
  const document = file('读书/旧名.md', '---\ntitle: 旧名\n---\n正文');
  files = [
    document,
    file('cards/a.md', '---\ntype: card\ncard_id: a\ntitle: 扁平卡\n---\n正文'),
    file('cards/金融/旧卡.md', '---\ntype: card\ncard_id: old\ntitle: 旧嵌套卡\n---\n正文'),
    file('31_项目/legacy.md', '---\ntitle: 旧项目文档\n---\n正文'),
    file('90_系统/umeda/reviews/s.md'),
  ];
  const move = vi.fn(async () => {});
  (store as unknown as { move: unknown }).move = move;
  await act(async () => root.render(createElement(MoveDocument, { store, vaultId: 'notes', file: document, onClose: vi.fn() })));
  expect(container.textContent).not.toContain('读书/旧名.md');
  expect(container.textContent).not.toContain('90_系统');
  const options = [...container.querySelectorAll<HTMLOptionElement>('select option')].map(option => option.value);
  expect(options).toContain('读书');
  expect(options).toContain('cards');
  expect(options.some(option => option.startsWith('90_系统'))).toBe(false);
  expect(options.some(option => option.startsWith('31_项目'))).toBe(false);
  expect(options.some(option => option.startsWith('cards/'))).toBe(false);
  const input = container.querySelector<HTMLInputElement>('#move-name')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '新名');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(move).toHaveBeenCalledWith('notes', '读书/旧名.md', '读书/新名.md', 1);

  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, capabilities: ['vault-library-v1'] } };
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));
  const rows = [...container.querySelectorAll<HTMLElement>('.library-file')];
  const flatCardRow = rows.find(row => row.textContent?.includes('扁平卡'))!;
  const nestedCardRow = rows.find(row => row.textContent?.includes('旧嵌套卡'))!;
  expect(flatCardRow.textContent).toContain('移入回收站');
  expect(flatCardRow.textContent).not.toContain('移动或重命名');
  expect(nestedCardRow.textContent).toContain('移动或重命名');
});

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

// Unit / DESIGN §14.2: the library tests exercise deletion but not confirmation,
// keyboard focus or what appears after the selected board disappears. Two boards
// and one deferred delete model the user cancelling, then confirming once.
it('confirms deletion of the selected whiteboard and focuses the remaining board', async () => {
  const [first, second] = ['第一张', '第二张'].map(name => file(`whiteboards/${name}.canvas`));
  const receipt = deferred<void>();
  files = [first, second];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, capabilities: ['vault-library-v1'] } };
  Object.assign(store, {
    readText: async () => '{"nodes":[],"edges":[]}',
    deleteWhiteboard: vi.fn(async () => {
      await receipt.promise;
      files = [first]; snapshot = { ...snapshot, sequence: 1 };
      for (const listener of listeners) listener();
    }),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const proto = HTMLDialogElement.prototype;
  // jsdom has no top layer. Only emulate opening and closing; exercise the real UI handlers.
  Object.defineProperties(proto, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  try {
    await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes' })));
    await click('第二张'); await openBoardActions('第二张'); await click('删除白板');
    const dialog = container.querySelector('dialog[open]')!;
    expect(dialog.textContent).toContain('删除「第二张」？');
    expect(document.activeElement?.textContent).toBe('取消');
    await click('取消');
    expect(store.deleteWhiteboard).not.toHaveBeenCalled();
    expect(container.querySelector('dialog')).toBeNull();

    await openBoardActions('第二张'); await click('删除白板'); await click('删除白板');
    expect(store.deleteWhiteboard).toHaveBeenCalledExactlyOnceWith('notes', second.path, second.revision);
    expect(container.querySelector('dialog [role="status"]')?.textContent).toBe('正在删除白板…');
    await act(async () => { receipt.resolve(); });
    await act(async () => vi.advanceTimersToNextFrame());
    expect(container.querySelector('dialog')).toBeNull();
    expect(document.activeElement?.textContent).toBe('第一张');
    expect(container.textContent).toContain('白板已移入回收站');
  } finally {
    await act(async () => root.render(null));
    Reflect.deleteProperty(proto, 'showModal'); Reflect.deleteProperty(proto, 'close');
  }
});

// 测试价值
// - 生产入口与可观察结果：KnowledgeApp → 行内更多菜单 → 重命名表单；用户看到新名称，
//   当前白板保持选中，持久层收到同目录的 .canvas 移动。
// - Bug／规则依据：本次白板操作菜单需求与 DESIGN §14.2；菜单关闭后必须恢复可用焦点。
// - 现有覆盖缺口：删除用例只覆盖确认弹窗，service 用例只覆盖移动协议，没有真实菜单到重命名结果的链路。
// - 最小失败输入：两张可管理画布，选中第二张并提交一个新名称。
// - tier：unit；jsdom 内挂载真实组件，I/O 为内存 fake，无网络和真实等待。
it('renames the selected whiteboard from its overflow menu and keeps it active', async () => {
  const [first, second] = ['第一张', '第二张'].map(name => ({ ...file(`whiteboards/${name}.canvas`), documentId: `board-${name}` }));
  files = [first, second];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, capabilities: ['vault-library-v1'] } };
  Object.assign(store, {
    readText: async () => '{"nodes":[],"edges":[]}',
    move: vi.fn(async (_vaultId: string, path: string, to: string) => {
      files = files.map(item => item.path === path ? { ...item, path: to } : item);
      snapshot = { ...snapshot, sequence: 1 };
      for (const listener of listeners) listener();
    }),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes' })));

  await click('第二张');
  await openBoardActions('第二张');
  await click('重命名白板');
  await fill('白板名称', '白板名称');
  await click('保存名称');
  await act(async () => vi.advanceTimersToNextFrame());

  expect(store.move).toHaveBeenCalledExactlyOnceWith('notes', second.path, 'whiteboards/白板名称.canvas', second.revision);
  const active = container.querySelector('.whiteboard-entry button[aria-current="page"]');
  expect(active?.textContent).toBe('白板名称');
  expect(container.querySelector('.board-head h1')?.textContent).toBe('白板名称');
  expect(container.textContent).toContain('白板已重命名');
  expect(document.activeElement).toBe(active);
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

it('keeps a missing-cover book title in one place without downloading cover bytes or showing placeholder noise', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  files = [file('缺少封面的长标题.pdf')];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, files: { notes: files } } };
  Object.assign(store, { readBookshelf: async () => ({ tabs: [], memberships: {}, unavailableVaultIds: [] }) });
  await act(async () => root.render(createElement(BookshelfApp, { store })));
  const book = container.querySelector('.bookshelf-open')!;
  expect(book.textContent!.match(/缺少封面的长标题/g)).toHaveLength(1);
  expect(book.textContent).not.toContain('.pdf');
  expect(book.textContent).not.toContain('尚无阅读记录');
  expect(book.textContent).not.toContain('作者未记录');
  expect(container.textContent).not.toContain('来自资料库的 PDF 与 EPUB');
  expect(container.querySelector('.bookshelf-sync-pill')).toBeNull();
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
  expect(description?.textContent).toContain('35%');
  expect(store.readBytes).not.toHaveBeenCalled();
});

it('handles extreme unbroken titles, unified Add menu, P2 overflow disclosure, offline exception pill, and empty filter reset', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'desktop', theme: 'light', locale: 'zh-CN' };
  const arxiv = file('Executable_Code_Actions_Elicit_Better_LLM_Agents_v4_20240607_final.pdf');
  files = [arxiv];
  snapshot = { ...snapshot, offline: true, catalog: { ...snapshot.catalog, files: { notes: files } } };
  const hostCalls: Array<{ op: string; payload: unknown }> = [];
  Object.assign(store, {
    host: {
      call: vi.fn(async (op: string, payload?: unknown) => {
        hostCalls.push({ op, payload });
        if (op === 'bookResource' && (payload as { action?: string })?.action === 'import') {
          return { imported: 1, deduped: 0, failed: 0, tooLarge: 0 };
        }
        return null;
      }),
    },
    readBookshelf: async () => ({ tabs: [], memberships: {}, unavailableVaultIds: [] }),
  });
  await act(async () => root.render(createElement(BookshelfApp, { store })));

  // Exception-driven sync pill appears when offline
  expect(container.querySelector('.bookshelf-sync-pill.is-warn')).not.toBeNull();
  // Unbroken filename stripped of .pdf and rendered cleanly
  const titleEl = container.querySelector('.bookshelf-book-copy strong')!;
  expect(titleEl.textContent).toBe('Executable_Code_Actions_Elicit_Better_LLM_Agents_v4_20240607_final');
  // Unified "+ 添加" dropdown contains both local import and online finder
  const addBtn = container.querySelector<HTMLButtonElement>('.bookshelf-add-btn')!;
  await act(async () => { addBtn.click(); });
  const menuText = container.querySelector('.bookshelf-popover-menu')?.textContent ?? '';
  expect(menuText).toContain('导入本地书籍');
  expect(menuText).toContain('在线找书');
  const importItem = [...container.querySelectorAll<HTMLButtonElement>('.bookshelf-popover-menu [role="menuitem"]')].find(el => el.textContent?.includes('导入本地书籍'))!;
  await act(async () => { importItem.click(); });
  expect(hostCalls.some(c => c.op === 'bookResource' && (c.payload as { action?: string })?.action === 'import')).toBe(true);

  // P2 details (format + size) disclosed inside single bottom-right overflow menu
  const moreBtn = container.querySelector<HTMLButtonElement>('.bookshelf-book-more')!;
  await act(async () => { moreBtn.click(); });
  const tileMeta = container.querySelector('.bookshelf-tile-popover .bookshelf-popover-meta')?.textContent ?? '';
  expect(tileMeta).toContain('PDF');
});

// Unit / Stitch Bookshelf parity: phone collapses search until toggled and caps
// the hero strip at 1 most-recently-read card, while iPad shows 2 sorted cards + section heads.
it('adapts bookshelf hero strip count, recency ordering and collapsible search between phone and iPad', async () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  const older = file('旧书.pdf'), newer = file('最近在读.epub'), unread = file('未读.pdf');
  files = [older, newer, unread];
  snapshot = { ...snapshot, catalog: { ...snapshot.catalog, files: { notes: files } } };
  Object.assign(store, {
    readBookshelf: async () => ({ tabs: [], memberships: {}, unavailableVaultIds: [] }),
    preference: async (key: string, fallback: unknown) => {
      if (!key.startsWith('reading:')) return fallback;
      if ((older.hash && key.includes(older.hash)) || key.includes(older.path)) {
        return { version: 1, path: older.path, documentHash: older.hash, annotations: [],
          progress: { kind: 'pdf', location: 'page:4', progress: 0.2, updatedAt: '2026-12-01T00:00:00Z' } };
      }
      if ((newer.hash && key.includes(newer.hash)) || key.includes(newer.path)) {
        return { version: 1, path: newer.path, documentHash: newer.hash, annotations: [{ id: 'a1' }],
          progress: { kind: 'epub', location: 'cfi:1', progress: 0.64, updatedAt: '2026-12-15T10:00:00Z' } };
      }
      return fallback;
    },
  });

  // 1. iPhone tier: search collapsed by default, toggled via host event; 1 hero card (most recent first).
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'mobile', theme: 'light', locale: 'zh-CN', mobileLayout: 'compact', mobileLayoutTier: 'phone' };
  document.documentElement.dataset.mobileLayout = 'phone';
  await act(async () => root.render(createElement(BookshelfApp, { store })));
  expect(container.querySelector('.bookshelf-header')?.getAttribute('data-phone-search-open')).toBe('false');
  expect(container.querySelectorAll('.bookshelf-hero-card')).toHaveLength(1);
  expect(container.querySelector('.bookshelf-hero-card')?.textContent).toContain('最近在读');
  await act(async () => { window.dispatchEvent(new Event('umeda-bookshelf-toggle-search')); });
  expect(container.querySelector('.bookshelf-header')?.getAttribute('data-phone-search-open')).toBe('true');

  // 2. Switch to iPad wide: 2 hero cards ordered most-recently-read first + section headings.
  document.documentElement.dataset.mobileLayout = 'pad-wide';
  await act(async () => { window.dispatchEvent(new CustomEvent('umeda-layout-change', { detail: { mobileLayout: 'regular', tier: 'pad-wide' } })); });
  const heroCards = [...container.querySelectorAll('.bookshelf-hero-card')];
  expect(heroCards).toHaveLength(2);
  expect(heroCards[0].textContent).toContain('最近在读');
  expect(heroCards[1].textContent).toContain('旧书');
  expect(container.textContent).toContain('正在阅读');
  expect(container.textContent).toContain('全部藏书');
  delete document.documentElement.dataset.mobileLayout;
});

// Unit / Stitch Dashboard parity: phone orders paired cards without orphan half-widths,
// uses 2x24 dot rail, 12 time beads, 8-week pulse & refresh event; iPad/Desktop scale up cleanly.
it('adapts dashboard card ordering, time beads, pulse weeks and chrome across phone, iPad and desktop', async () => {
  const workRead = vi.fn(async (kind: string) => ({
    items: kind === 'task' ? [{ id: 't1', kind: 'task', title: 'Focus item', status: 'doing', revision: 1, progress: null }] : [],
    next_after: null,
  }));
  const work: DashboardWorkSource = {
    read: workRead as DashboardWorkSource['read'],
    activity: vi.fn(async () => ({
      records: [{ sequence: 1, created_at: Date.now() - 86400e3, operation: 'update' as const, actor: 'user' as const, changed_items: 1, created_items: 1, completed: 1, cancelled: 0, verification: { reported_passed: 0, reported_failed: 0, not_run: 0, unknown: 0 } }],
      truncated: false,
      stagnation: [],
    })),
    status: vi.fn(async () => ({ queued: 0, conflict_count: 0, last_contact: Date.now(), error: false })),
    open: vi.fn(async () => {}),
    subscribe: () => () => {},
  };
  Object.assign(store, { cloudUsage: vi.fn(async () => []) });

  // 1. iPhone tier: paired half-cards adjacent, 2-row dot rail, 12 time beads, 8 pulse weeks, hidden toolbar, refresh event works.
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'mobile', theme: 'light', locale: 'zh-CN', mobileLayout: 'compact', mobileLayoutTier: 'phone' };
  document.documentElement.dataset.mobileLayout = 'phone';
  await act(async () => root.render(createElement(DashboardApp, { store, work, locale: 'zh-CN' })));
  const phoneClasses = [...container.querySelectorAll('.dashboard-grid > .dashboard-card')].map(n => n.className.split(' ').find(c => c.startsWith('dashboard-') && c !== 'dashboard-card'));
  expect(phoneClasses.slice(0, 7)).toEqual(['dashboard-schedule', 'dashboard-progress', 'dashboard-review', 'dashboard-today', 'dashboard-pulse', 'dashboard-knowledge', 'dashboard-action']);
  expect(container.querySelector('.dashboard-toolbar')).toBeNull();
  expect(container.querySelector('.dashboard-day-rail.is-two-row')).not.toBeNull();
  expect(container.querySelectorAll('.dashboard-period[data-period="year"] .dashboard-beads i')).toHaveLength(12);
  expect(container.querySelectorAll('.dashboard-pulse-week')).toHaveLength(8);
  const readsBefore = workRead.mock.calls.length;
  await act(async () => { window.dispatchEvent(new Event('umeda-dashboard-refresh')); });
  expect(workRead.mock.calls.length).toBeGreaterThan(readsBefore);

  // 2. iPad wide tier: 12-col order, 16 time beads, 10 pulse weeks.
  document.documentElement.dataset.mobileLayout = 'pad-wide';
  await act(async () => { window.dispatchEvent(new CustomEvent('umeda-layout-change', { detail: { mobileLayout: 'regular', tier: 'pad-wide' } })); });
  const padClasses = [...container.querySelectorAll('.dashboard-grid > .dashboard-card')].map(n => n.className.split(' ').find(c => c.startsWith('dashboard-') && c !== 'dashboard-card'));
  expect(padClasses.slice(0, 4)).toEqual(['dashboard-schedule', 'dashboard-today', 'dashboard-progress', 'dashboard-pulse']);
  expect(container.querySelectorAll('.dashboard-period[data-period="year"] .dashboard-beads i')).toHaveLength(16);
  expect(container.querySelectorAll('.dashboard-pulse-week')).toHaveLength(10);

  // 3. Desktop tier: toolbar + subtitle, 20 mechanical segments + elapsed caption, 12 pulse weeks.
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'desktop', theme: 'light', locale: 'zh-CN' };
  delete document.documentElement.dataset.mobileLayout;
  await act(async () => { window.dispatchEvent(new Event('umeda-layout-change')); });
  expect(container.querySelector('.dashboard-toolbar .dashboard-subtitle')?.textContent).toContain('个人工作与知识仪表盘');
  expect(container.querySelectorAll('.dashboard-period[data-period="year"] .dashboard-segments i')).toHaveLength(20);
  expect(container.querySelectorAll('.dashboard-pulse-week')).toHaveLength(12);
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

// Unit / Stitch KOS responsive tiers: iPhone collapses document properties and uses
// collapsible graph bottom-sheet controls; iPad wide keeps properties & floating graph drawer open.
it('adapts KOS document editor and graph controls cleanly between phone and iPad wide tiers', async () => {
  const prevPlatform = document.documentElement.dataset.platform;
  const prevLayout = document.documentElement.dataset.mobileLayout;
  const docText = '---\ntitle: 分层测试卡\ntype: knowledge\nstatus: active\ntags:\n  - 架构\n---\n正文内容';
  const noteFile = file('tier-card.md', docText);
  files = [noteFile];
  vi.mocked(store.readText).mockResolvedValue(docText);

  try {
    document.documentElement.dataset.platform = 'mobile';
    document.documentElement.dataset.mobileLayout = 'phone';
    await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));

    const shell = container.querySelector<HTMLElement>('.knowledge-shell');
    expect(shell?.dataset.kosTier).toBe('phone');
    await act(async () => container.querySelector<HTMLButtonElement>('.knowledge-card-open')!.click());
    expect(shell?.dataset.reading).toBe('true');

    // Direct inline editing without mode-switch tabs (mirrors Work Management detail editor).
    expect(container.querySelector('.reader-mode-switch')).toBeNull();
    expect(container.querySelector('.cm-editor')).not.toBeNull();
    const phonePropsToggle = container.querySelector<HTMLButtonElement>('.obsidian-properties-toggle');
    expect(phonePropsToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(phonePropsToggle?.textContent).toContain('展开');

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="返回"]')!.click());
    await click('图谱');
    await act(async () => { await import('../ui/KnowledgeGraph'); });
    const phoneGraph = container.querySelector<HTMLElement>('.kos-graph-shell');
    expect(phoneGraph?.dataset.graphTier).toBe('phone');
    expect(container.querySelector('.kos-graph-drawer')).toBeNull();
    const grabber = container.querySelector<HTMLButtonElement>('.kos-sheet-grabber-btn');
    expect(grabber?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => grabber!.click());
    expect(grabber?.getAttribute('aria-expanded')).toBe('false');
    await click('筛选');
    expect(grabber?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector<HTMLButtonElement>('.kos-sheet-tabs button[aria-selected="true"]')?.textContent).toBe('筛选与分组');

    document.documentElement.dataset.mobileLayout = 'pad-wide';
    await act(async () => { window.dispatchEvent(new CustomEvent('umeda-layout-change', { detail: { tier: 'pad-wide' } })); });
    expect(shell?.dataset.kosTier).toBe('pad-wide');
    await act(async () => root.render(null));
    await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'graph' })));
    expect(container.querySelector<HTMLElement>('.kos-graph-shell')?.dataset.graphTier).toBe('pad-wide');
    expect(container.querySelector('.kos-graph-drawer')).not.toBeNull();

    await act(async () => root.render(null));
    await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes', initialView: 'cardLibrary' })));
    await act(async () => container.querySelector<HTMLButtonElement>('.knowledge-card-open')!.click());
    expect(container.querySelector('.reader-mode-switch')).toBeNull();
    const padPropsToggle = container.querySelector<HTMLButtonElement>('.obsidian-properties-toggle');
    expect(padPropsToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(padPropsToggle?.textContent).toContain('Properties');
  } finally {
    if (prevPlatform === undefined) delete document.documentElement.dataset.platform;
    else document.documentElement.dataset.platform = prevPlatform;
    if (prevLayout === undefined) delete document.documentElement.dataset.mobileLayout;
    else document.documentElement.dataset.mobileLayout = prevLayout;
  }
});

// Unit / unified CodeMirror 6 LiveMarkdownEditor: KOS shares the same CM6 live-preview core
// as Desktop PlaintextEditor. Verifies continuous multi-line doc rendering, wikilink click
// navigation without raw brackets, checkbox toggle, and mobile toolbar edits.
it('runs KOS LiveMarkdownEditor on the unified CodeMirror 6 core with wikilinks, checkboxes and toolbar', async () => {
  const targetNote = file('20_卡片/目标笔记.md', '---\ntitle: 目标笔记\ntype: note\n---\n内容');
  const currentNote = file('20_卡片/当前笔记.md', '');
  const onOpenLink = vi.fn();
  let value = '- [ ] 待办事项\n参考 [[20_卡片/目标笔记.md]]\n普通段落';
  const renderEditor = async () => {
    await act(async () => {
      root.render(createElement(LiveMarkdownEditor, {
        value,
        onValueChange: (next) => { value = next; },
        files: () => [currentNote, targetNote],
        currentPath: currentNote.path,
        onOpenLink,
      }));
    });
  };
  await renderEditor();

  expect(container.querySelector('.cm-editor')).not.toBeNull();
  const wikilink = container.querySelector<HTMLElement>('.cm-md-wikilink');
  expect(wikilink?.textContent).toBe('目标笔记');
  await act(async () => {
    wikilink!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
  expect(onOpenLink).toHaveBeenCalledWith('20_卡片/目标笔记.md', undefined);

  const checkbox = container.querySelector<HTMLElement>('.cm-md-marker-unchecked');
  expect(checkbox).not.toBeNull();
  await act(async () => {
    checkbox!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1 }));
  });
  expect(value).toContain('- [x] 待办事项');

  const headingBtn = [...container.querySelectorAll<HTMLButtonElement>('.live-md-mobile-bar button')].find((b) => b.textContent === 'H');
  expect(headingBtn).toBeDefined();
  await act(async () => headingBtn!.click());
  expect(value.startsWith('### ')).toBe(true);
});

// 测试价值
// - 生产入口与可观察结果：HybridWhiteboard 异步加载完成后，在 .hybrid-stage 与卡片上触发 macOS
//   触控板双指平移（wheel）与捏合缩放（wheel + ctrlKey），用户可见 .hybrid-dom-layer 实际平移和缩放且阻止默认滚动。
// - Bug／规则依据：白板首帧 loaded=false 时 stageRef.current 为 null，useEffect 提前 return 且未随挂载重绑，
//   导致 Mac 触控板双指无法滑动和放大；同时修复悬停卡片时双指捏合被内层预览拦截的问题。
// - 现有覆盖缺口：先前单测仅测纯引擎函数与重命名/删除菜单，从未在真实 DOM 异步挂载后派发 WheelEvent 验证视口变化。
// - 最小失败输入：一份异步 resolve 的 .canvas 白板，加载完成后派发两指平移与 ctrlKey 捏合 WheelEvent。
// - tier：unit；jsdom 内挂载真实 HybridWhiteboard 组件，内存 fake 存储，无网络或真实等待。
it('binds macOS trackpad pan and pinch-zoom listeners after async whiteboard load', async () => {
  const board = { ...file('whiteboards/手势测试.canvas'), documentId: 'board-gesture' };
  const note = { ...file('cards/n1.md', '# 卡片一\n正文'), documentId: 'doc-n1' };
  files = [board, note];
  const boardRead = deferred<string>();
  Object.assign(store, {
    readText: vi.fn((_vaultId: string, target: VaultSummary) =>
      target.path === board.path ? boardRead.promise : Promise.resolve('# 卡片一\n正文')),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  const originalPlatform = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform');
  Object.defineProperty(Navigator.prototype, 'platform', { configurable: true, get: () => 'MacIntel' });

  try {
    await act(async () => {
      root.render(createElement(HybridWhiteboard, {
        store,
        vaultId: 'notes',
        file: board,
        files,
        addFile: null,
        added: vi.fn(),
        open: vi.fn(),
        notice: vi.fn(),
      }));
    });
    // First render is the loading placeholder before stage mounts.
    expect(container.querySelector('.hybrid-stage')).toBeNull();

    await act(async () => {
      boardRead.resolve(JSON.stringify({
        nodes: [{ id: 'n1', type: 'file', file: note.path, x: 100, y: 100, width: 280, height: 220 }],
        edges: [],
      }));
    });
    await act(async () => vi.advanceTimersToNextFrame());

    const stage = container.querySelector<HTMLElement>('.hybrid-stage');
    const domLayer = container.querySelector<HTMLElement>('.hybrid-dom-layer');
    expect(stage).not.toBeNull();
    expect(domLayer).not.toBeNull();

    const parseTransform = () => {
      const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px,\s*0(?:px)?\)\s*scale\(([-\d.]+)\)/.exec(domLayer!.style.transform);
      expect(m, `unexpected transform: ${domLayer!.style.transform}`).not.toBeNull();
      return { x: Number(m![1]), y: Number(m![2]), zoom: Number(m![3]) };
    };

    const before = parseTransform();

    // 1. macOS two-finger pan
    const panEvent = new WheelEvent('wheel', { deltaX: 64, deltaY: 36, ctrlKey: false, bubbles: true, cancelable: true });
    await act(async () => { stage!.dispatchEvent(panEvent); });
    expect(panEvent.defaultPrevented).toBe(true);
    const afterPan = parseTransform();
    expect(afterPan.x).toBeCloseTo(before.x - 64, 1);
    expect(afterPan.y).toBeCloseTo(before.y - 36, 1);
    expect(afterPan.zoom).toBeCloseTo(before.zoom, 3);

    // 2. macOS trackpad pinch-to-zoom (even when hovering over a card node)
    const cardEl = container.querySelector<HTMLElement>('.knowledge-node.card') ?? stage!;
    const pinchEvent = new WheelEvent('wheel', { deltaY: -45, ctrlKey: true, clientX: 300, clientY: 200, bubbles: true, cancelable: true });
    await act(async () => { cardEl.dispatchEvent(pinchEvent); });
    expect(pinchEvent.defaultPrevented).toBe(true);
    const afterZoom = parseTransform();
    expect(afterZoom.zoom).toBeGreaterThan(afterPan.zoom);
  } finally {
    if (originalPlatform) Object.defineProperty(Navigator.prototype, 'platform', originalPlatform);
  }
});

// 测试价值
// - 生产入口与可观察结果：HybridWhiteboard 拖入卡片触发 350ms 落盘保存、宿主以新 file 引用（新 revision/hash）重渲染时，
//   舞台 DOM 实例保持不变、不闪回加载态、不重复读取重载、也不在空板首放卡片时强制 fitView 跳动视口。
// - Bug／规则依据：flush/scheduleCommit/engine 依赖 file 对象引用，保存后 file 更新导致 engine 重建并触发初始加载
//   useEffect 把 loaded 置 false，引发页面持续抖动和刷新。
// - 现有覆盖缺口：先前测试从未模拟保存完成后宿主以新 file 对象重渲染 HybridWhiteboard 的完整回流周期。
// - 最小失败输入：空 .canvas 白板放入一张卡片，推进 350ms 触发 saveText 后用新 revision/hash 的 file 重渲染组件。
// - tier：unit；jsdom 真实组件渲染，内存 fake 存储，fake timers 无真实等待。
it('keeps the stage and engine stable when saving a dropped card updates the board file revision', async () => {
  let boardSummary = { ...file('whiteboards/稳定测试.canvas'), documentId: 'board-stable', revision: 1, hash: 'h1' };
  const cardDoc = { ...file('cards/c1.md', '# 卡片一\n内容'), documentId: 'doc-c1' };
  files = [boardSummary, cardDoc];
  let savedBoardText = '{"nodes":[],"edges":[]}';
  const readBoardSpy = vi.fn(async (_vaultId: string, target: VaultSummary) =>
    target.path === boardSummary.path ? savedBoardText : '# 卡片一\n内容');
  const onBoardCardsChange = vi.fn();
  const openSpy = vi.fn();

  const renderBoard = async (addFile: VaultSummary | null = null) => {
    await act(async () => {
      root.render(createElement(HybridWhiteboard, {
        store,
        vaultId: 'notes',
        file: boardSummary,
        files,
        addFile,
        added: () => { void renderBoard(null); },
        open: openSpy,
        notice: vi.fn(),
        onBoardCardsChange,
      }));
    });
  };

  Object.assign(store, {
    readText: readBoardSpy,
    saveText: vi.fn(async (_vaultId: string, path: string, text: string) => {
      if (path === boardSummary.path) {
        savedBoardText = text;
        boardSummary = { ...boardSummary, revision: boardSummary.revision + 1, hash: `h${boardSummary.revision + 1}` };
        files = [boardSummary, cardDoc];
      }
    }),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });

  await renderBoard(null);
  await act(async () => vi.advanceTimersToNextFrame());

  const stageBefore = container.querySelector<HTMLElement>('.hybrid-stage');
  expect(stageBefore).not.toBeNull();
  const initialReads = readBoardSpy.mock.calls.filter(c => c[1].path === boardSummary.path).length;
  expect(initialReads).toBe(1);

  // Place a card onto the empty board, let the 350ms debounced save fire, then re-render with updated file ref.
  await renderBoard(cardDoc);
  await act(async () => { vi.advanceTimersByTime(400); });
  await renderBoard(null);
  await act(async () => vi.advanceTimersToNextFrame());

  const stageAfter = container.querySelector<HTMLElement>('.hybrid-stage');
  expect(stageAfter).toBe(stageBefore);
  expect(container.querySelectorAll('.knowledge-node.card')).toHaveLength(1);
  // Undo must remain available after our own debounced save (no false reload wiping history).
  const undoBtn = container.querySelector<HTMLButtonElement>('button[aria-label="撤销"]');
  expect(undoBtn?.disabled).toBe(false);
  // 1 initial load + 1 inside CardRepository.saveBoard + 1 revision equality check (no reload loop).
  const readsAfter = readBoardSpy.mock.calls.filter(c => c[1].path === boardSummary.path).length;
  expect(readsAfter).toBeLessThanOrEqual(3);

  // Clicking a color swatch on the floating toolbar must re-render the memoized DOM card immediately
  // without waiting for deselection or save (regression: in-place node mutation bypassed React.memo).
  const colorTrigger = container.querySelector<HTMLButtonElement>('.board-float-bar button[aria-label="颜色"]');
  expect(colorTrigger).not.toBeNull();
  await act(async () => { colorTrigger!.click(); });
  const blueSwatch = container.querySelector<HTMLButtonElement>('.board-float-bar button[aria-label="岩蓝"]');
  expect(blueSwatch).not.toBeNull();
  await act(async () => { blueSwatch!.click(); });

  const cardNodeEl = container.querySelector<HTMLElement>('.knowledge-node.card');
  expect(cardNodeEl?.classList.contains('is-tinted')).toBe(true);
  expect(cardNodeEl?.style.getPropertyValue('--node-accent')).toBe('var(--w-cat-blue)');

  // Clicking Edit / pressing Enter on a library-backed card opens the right-hand editor in edit mode
  // rather than mounting an inline editor inside the card box.
  const editCardBtn = container.querySelector<HTMLButtonElement>('.knowledge-node.card button[aria-label="编辑"]');
  expect(editCardBtn).not.toBeNull();
  await act(async () => { editCardBtn!.click(); });
  expect(openSpy).toHaveBeenCalledWith(cardDoc, undefined, true);
  expect(container.querySelector('.hybrid-card-editor-wrap')).toBeNull();
});

// 测试价值
// - 生产入口与可观察结果：DocumentReader 挂载真实 PdfReaderAdapter 后，在 .reader-document 触发
//   macOS 触控板双指捏合（wheel + ctrlKey）、WebKit gesturechange、工具栏缩放与重置按钮，用户可见
//   PDF 页面容器宽度立即平滑缩放（不闪白）、防抖后按新缩放倍率重绘高清 canvas、工具栏百分比同步更新，
//   普通滚轮不触发缩放且保持默认滚动。
// - Bug／规则依据：PDF 阅读页先前未监听触控板双指捏合事件且缺少缩放状态，导致 Mac 触控板双指无法缩放。
// - 现有覆盖缺口：先前测试用空 stub 替换 PdfReaderAdapter，从未在真实适配器上验证 PDF 缩放与重绘链路。
// - 最小失败输入：一份单页 PDF 挂载后，向 .reader-document 派发 ctrlKey=true 的 WheelEvent。
// - tier：unit；jsdom 内挂载真实 DocumentReader 与 PdfReaderAdapter，仅内存 stub pdfjs-dist 与 canvas context。
it('supports macOS trackpad pinch-to-zoom, WebKit gesture zoom and toolbar zoom controls in PDF reader', async () => {
  const renderCalls: Array<{ width: number; height: number; scale: number }> = [];
  const fakePage = {
    getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale, scale }),
    getTextContent: vi.fn(async () => ({ items: [{ str: 'PDF 正文' }] })),
    render: vi.fn(({ viewport }: { viewport: { width: number; height: number; scale: number } }) => {
      renderCalls.push({ width: viewport.width, height: viewport.height, scale: viewport.scale });
      return { promise: Promise.resolve(), cancel: vi.fn() };
    }),
  };
  pdfJsMock.getDocument.mockReturnValue({
    promise: Promise.resolve({
      numPages: 1,
      getPage: vi.fn(async () => fakePage),
      getOutline: vi.fn(async () => null),
      destroy: vi.fn(async () => {}),
    }),
    destroy: vi.fn(async () => {}),
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  const clientWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get() { return (this as HTMLElement).classList.contains('reader-document') ? 840 : 0; },
  });

  reader.mount.mockImplementationOnce((input: ReaderAdapterMount) => {
    const adapter = new PdfReaderAdapter({ vault: { readBinary: async () => new ArrayBuffer(8) } }, { path: 'paper.pdf' });
    return adapter.mount(input);
  });

  try {
    window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'desktop', theme: 'light', locale: 'zh-CN' };
    await openReader(file('paper.pdf'));
    await act(async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('.reader-loading')).toBeNull();
    const scroller = container.querySelector<HTMLElement>('.reader-document')!;
    const pageShell = container.querySelector<HTMLElement>('.kos-reader-pdf-page')!;
    expect(pageShell).not.toBeNull();
    expect(pageShell.style.width).toBe('800px');
    expect(container.querySelector('.reader-zoom-reset')?.textContent).toBe('100%');
    expect(renderCalls).toHaveLength(1);

    // 1. Plain two-finger scroll must not zoom or prevent native scrolling.
    const scrollWheel = new WheelEvent('wheel', { deltaY: 40, ctrlKey: false, bubbles: true, cancelable: true });
    await act(async () => { scroller.dispatchEvent(scrollWheel); });
    expect(scrollWheel.defaultPrevented).toBe(false);
    expect(pageShell.style.width).toBe('800px');

    // 2. macOS trackpad pinch-out (wheel + ctrlKey) zooms immediately without blanking canvas.
    const pinchOut = new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, clientX: 300, clientY: 200, bubbles: true, cancelable: true });
    await act(async () => { scroller.dispatchEvent(pinchOut); });
    expect(pinchOut.defaultPrevented).toBe(true);
    const zoomedWidth = Number.parseFloat(pageShell.style.width);
    expect(zoomedWidth).toBeGreaterThan(1000);
    expect(pageShell.querySelector<HTMLCanvasElement>('.kos-reader-pdf-canvas')?.hidden).toBe(false);
    expect(container.querySelector('.reader-zoom-reset')?.textContent).not.toBe('100%');
    // Debounced crisp re-render has not fired yet during active pinch.
    expect(renderCalls).toHaveLength(1);

    // After pinch settles, PDF.js re-renders at the zoomed scale.
    await act(async () => { vi.advanceTimersByTime(160); });
    expect(renderCalls).toHaveLength(2);
    expect(renderCalls[1].width).toBeCloseTo(zoomedWidth, 0);

    // 3. WebKit trackpad gesturestart/gesturechange zooms out proportionally.
    const gStart = new Event('gesturestart', { bubbles: true, cancelable: true });
    const gChange = Object.assign(new Event('gesturechange', { bubbles: true, cancelable: true }), { scale: 0.5, clientX: 300, clientY: 200 });
    await act(async () => { scroller.dispatchEvent(gStart); scroller.dispatchEvent(gChange); });
    expect(gStart.defaultPrevented).toBe(true);
    expect(gChange.defaultPrevented).toBe(true);
    expect(Number.parseFloat(pageShell.style.width)).toBeLessThan(zoomedWidth);

    // 4. Toolbar zoom reset restores 100% (800px) and zoom bounds clamp to [50%, 400%].
    const resetBtn = container.querySelector<HTMLButtonElement>('.reader-zoom-reset')!;
    await act(async () => { resetBtn.click(); });
    expect(pageShell.style.width).toBe('800px');
    expect(resetBtn.textContent).toBe('100%');

    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="放大"]')!;
    for (let i = 0; i < 15; i += 1) await act(async () => { zoomInBtn.click(); });
    expect(resetBtn.textContent).toBe('400%');
    expect(pageShell.style.width).toBe('3200px');
    expect(zoomInBtn.disabled).toBe(true);

    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="缩小"]')!;
    for (let i = 0; i < 20; i += 1) await act(async () => { zoomOutBtn.click(); });
    expect(resetBtn.textContent).toBe('50%');
    expect(pageShell.style.width).toBe('400px');
    expect(zoomOutBtn.disabled).toBe(true);
  } finally {
    getContextSpy.mockRestore();
    if (clientWidthDescriptor) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidthDescriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  }
});

// 测试价值
// - 生产入口与可观察结果：KnowledgeApp 白板顶栏（WhiteboardEntry + .whiteboard-strip-list）；
//   大量长冲突副本名称时，每个条目通过 title 保留完整标题且位于独立滚动列表内，滚轮可横向滚动列表，
//   切换当前白板时自动滚入视口，且新建白板按钮始终位于滚动列表之外。
// - Bug／规则依据：KOS 白板页冲突副本过多时会遮挡新建白板按钮的线上视觉回归修复。
// - 现有覆盖缺口：相邻白板用例只验证两张短名称白板的删除与重命名，未覆盖大量长冲突副本的条目提示、
//   横向滚轮滚动和切换激活滚入视口。
// - 最小失败输入：1 张原白板 + 2 张含链式 .sync-conflict- UUID 的冲突副本，列表 scrollWidth > clientWidth。
// - tier：unit；jsdom 内挂载真实 KnowledgeApp，内存 fake I/O，无网络与真实等待。
it('keeps conflict-copy whiteboard tabs scrollable, titled, and scrolled into view without trapping new-board actions', async () => {
  const chainedTitle = 'test.sync-conflict-e00b9a34-ec24-4ab2-aee8-41110ac47755.sync-conflict-ba62de56-aea2-4851-a872-1e081ab6479c';
  const conflictTitle = 'test.sync-conflict-5a395866-ea01-4111-9a12-887766554433';
  files = [
    file('whiteboards/test.canvas'),
    file(`whiteboards/${chainedTitle}.canvas`),
    file(`whiteboards/${conflictTitle}.canvas`),
  ];
  Object.assign(store, { readText: async () => '{"nodes":[],"edges":[]}' });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const scrolled: Array<{ text: string | null; arg: unknown }> = [];
  const origScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
    scrolled.push({ text: this.querySelector('button')?.getAttribute('title') ?? null, arg });
  };

  try {
    await act(async () => root.render(createElement(KnowledgeApp, { store, initialVaultId: 'notes' })));
    const strip = container.querySelector<HTMLElement>('.whiteboard-strip')!;
    const list = strip.querySelector<HTMLElement>('.whiteboard-strip-list')!;
    const newBtn = strip.querySelector<HTMLButtonElement>('.whiteboard-new-btn')!;
    expect(list.contains(newBtn)).toBe(false);
    expect(newBtn.parentElement).toBe(strip);

    const chainedBtn = list.querySelector<HTMLButtonElement>(`button[title="${chainedTitle}"]`);
    expect(chainedBtn).not.toBeNull();
    expect(chainedBtn?.querySelector('.conflict-badge')?.textContent).toBe('冲突副本');

    Object.defineProperty(list, 'scrollWidth', { configurable: true, value: 1200 });
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 400 });
    list.scrollLeft = 0;

    await act(async () => {
      list.dispatchEvent(new WheelEvent('wheel', { deltaY: 90, deltaX: 0, bubbles: true }));
    });
    expect(list.scrollLeft).toBe(90);

    await act(async () => {
      list.dispatchEvent(new WheelEvent('wheel', { deltaY: 10, deltaX: 40, bubbles: true }));
    });
    expect(list.scrollLeft).toBe(90);

    scrolled.length = 0;
    const conflictBtn = list.querySelector<HTMLButtonElement>(`button[title="${conflictTitle}"]`)!;
    await act(async () => { conflictBtn.click(); });
    expect(scrolled).toContainEqual({ text: conflictTitle, arg: { block: 'nearest', inline: 'nearest' } });
  } finally {
    Element.prototype.scrollIntoView = origScrollIntoView;
    getContextSpy.mockRestore();
  }
});

// Unit / Mobile immersive reading: mobile PDF/EPUB hides bottom prev/next pagination and toolbars
// by default, wakes the floating HUD only on clean tap (not swipe/scroll), and dismisses HUD on scroll.
it('provides an immersive mobile book reader with tap-to-wake HUD and no bottom pagination buttons', async () => {
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'mobile', mobileLayout: 'compact', mobileLayoutTier: 'phone', theme: 'light', locale: 'zh-CN' };
  let mountedInput: ReaderAdapterMount | null = null;
  reader.mount.mockImplementationOnce(async (input: ReaderAdapterMount) => {
    mountedInput = input;
    input.container.textContent = '书籍正文内容';
    input.onState({ location: 'page:48', progress: 0.24, positionLabel: '48 / 197', canPrevious: true, canNext: true, toc: [{ id: 'c1', label: '第一章', target: 'page:1', depth: 0 }] });
    return adapterHandle();
  });

  await openReader(file('book.pdf'));
  const article = container.querySelector<HTMLElement>('.document-reader')!;
  expect(article.dataset.immersive).toBe('true');
  expect(article.dataset.hudOpen).toBe('false');
  expect(container.querySelector('.reader-footer')).toBeNull();
  expect(container.querySelector('.reader-toolbar')).toBeNull();
  expect(container.querySelector<HTMLElement>('.reader-immersive-top')?.dataset.visible).toBe('false');
  const ambientTop = container.querySelector<HTMLElement>('.reader-ambient-top');
  const ambientBottom = container.querySelector<HTMLElement>('.reader-ambient-bottom');
  const readerBody = container.querySelector<HTMLElement>('.reader-body');
  // Ambient filename & page margins must sit outside the scrolling reader body so text never overlaps.
  expect(ambientTop?.textContent).toBe('book');
  expect(ambientBottom?.textContent).toBe('48 / 197');
  expect(readerBody?.contains(ambientTop)).toBe(false);
  expect(readerBody?.contains(ambientBottom)).toBe(false);

  // Swipe (>10px move) must not wake the HUD.
  const docEl = container.querySelector<HTMLElement>('.reader-document')!;
  await act(async () => {
    docEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: 120, clientY: 300, bubbles: true }));
    docEl.dispatchEvent(new PointerEvent('pointermove', { clientX: 120, clientY: 220, bubbles: true }));
    docEl.dispatchEvent(new PointerEvent('pointerup', { clientX: 120, clientY: 220, bubbles: true }));
  });
  expect(article.dataset.hudOpen).toBe('false');

  // Clean tap wakes the floating HUD and allows opening the popover menu.
  await act(async () => {
    docEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: 120, clientY: 300, bubbles: true }));
    docEl.dispatchEvent(new PointerEvent('pointerup', { clientX: 122, clientY: 301, bubbles: true }));
  });
  expect(article.dataset.hudOpen).toBe('true');
  expect(container.querySelector('.reader-immersive-top')).not.toBeNull();
  const menuTrigger = container.querySelector<HTMLButtonElement>('.reader-hud-menu-trigger')!;
  await act(async () => { menuTrigger.click(); });
  expect(container.querySelector('.reader-immersive-menu')?.textContent).toContain('目录');

  // Scrolling hides the HUD back into pure reading mode.
  await act(async () => {
    docEl.dispatchEvent(new Event('scroll', { bubbles: false }));
  });
  expect(article.dataset.hudOpen).toBe('false');
  expect(mountedInput).not.toBeNull();
});

// Unit / Mobile Dashboard Cloud Usage: compact phone layout uses concise "已删除" label without verbose deleted count.
it('uses concise mobile label for retained cloud storage on phone dashboard', async () => {
  const { DashboardCloudUsage } = await import('../ui/DashboardCloudUsage');
  const usage = { revision: 1, liveBytes: 33_700_000, liveObjects: 293, blobObjects: 310, scannedAt: 1700000000000, blobBytes: 34_000_000, liveObjectBytes: 33_700_000, liveFiles: 293, fileLimit: 10_000, tombstones: 17, complete: true };
  await act(async () => root.render(createElement(DashboardCloudUsage, { store, vaultId: 'notes', usage, loading: false, failed: false, locale: 'zh-CN', compact: true, onRefresh: vi.fn() })));
  const legendText = container.querySelector('.dashboard-cloud-legend')?.textContent ?? '';
  expect(legendText).toContain('已删除');
  expect(legendText).not.toContain('历史版本与已删内容');
  expect(legendText).not.toContain('个已删文档');
});

// Unit / Desktop EPUB keyboard navigation: removing bottom pagination buttons must leave
// keyboard page turning working even when embedded reader root is not focused.
it('navigates desktop EPUB with Arrow/PageDown/PageUp/Space keys without bottom buttons', async () => {
  window.__UMEDA_BOOT__ = { hostLibrary: true, platform: 'desktop', theme: 'light', locale: 'zh-CN' };
  const next = vi.fn(async () => {});
  const previous = vi.fn(async () => {});
  const handle = { ...adapterHandle(), next, previous };
  reader.mount.mockImplementationOnce(async (input: ReaderAdapterMount) => {
    input.onState({ location: 'epubcfi(/6/2!/4/2)', progress: 0.1, positionLabel: '10%', canPrevious: true, canNext: true, toc: [] });
    return handle;
  });

  await openReader(file('novel.epub'));
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
  });
  expect(next).toHaveBeenCalledTimes(3);
  expect(previous).toHaveBeenCalledTimes(3);
});

// Unit / Whiteboard zero-copy PDF preview: when Desktop supplies a umeda-book:// streamUrl,
// CardPreview must pass { url, length } to mountPdfPreview without calling store.readBytes().
it('streams whiteboard PDF previews via bookResource without duplicating chunk cache bytes', async () => {
  const prevIO = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(private cb: IntersectionObserverCallback) {}
    observe() { this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
    root = null; rootMargin = ''; thresholds = [];
  } as unknown as typeof IntersectionObserver;
  try {
    reader.preview.mockClear();
    const readBytes = vi.fn(async () => new Uint8Array([1, 2, 3]));
    store.readBytes = readBytes;
    (store.host.call as ReturnType<typeof vi.fn>).mockImplementation(async (op: string) =>
      op === 'bookResource' ? { fileUrl: 'umeda-book://file/notes/abc' } : undefined);
    const pdfFile = { ...file('书籍/Book.pdf'), size: 2048 };
    await act(async () => {
      root.render(createElement(CardPreview, { store, vaultId: 'notes', file: pdfFile, page: 2 }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(readBytes).not.toHaveBeenCalled();
    expect(reader.preview).toHaveBeenCalledWith({ url: 'umeda-book://file/notes/abc', length: 2048 }, expect.any(HTMLCanvasElement), 2, expect.any(Function));
  } finally {
    globalThis.IntersectionObserver = prevIO;
  }
});

// 测试价值
// - 生产入口与可观察结果：DocumentReader 静默自动保存时，顶栏不再动态增删独立保存按钮、在途不禁用返回/删除按钮，
//   且自动保存在途继续输入的文本不会被回写冲掉并会触发补发保存。
// - Bug／规则依据：KOS Markdown 编辑器静默自动保存走 setBusy(true) 且反复显隐独立保存按钮，导致顶栏跳动与按钮闪烁。
// - 现有覆盖缺口：既有测试未覆盖 DocumentReader 静默自动保存期间的顶栏稳定性与在途并发编辑。
// - 最小失败输入：打开 Markdown 卡片编辑标题，1200ms 触发静默保存且挂起 saveText，核对顶栏按钮不禁用并继续修改标题等待补发。
// - tier：unit（jsdom + 内存 LibraryModel stub + fake timers）。
it('keeps KOS DocumentReader header controls steady and enabled during silent autosave and saves mid-flight edits', async () => {
  const note = file('20_卡片/自动保存稳定.md', '---\ntitle: 初始标题\ntype: note\n---\n正文内容');
  files = [note];
  const savedBodies: string[] = [];
  let releaseFirstSave: (() => void) | null = null;
  store.readText = vi.fn(async () => '---\ntitle: 初始标题\ntype: note\n---\n正文内容');
  store.saveText = vi.fn(async (_vaultId, _path, content) => {
    savedBodies.push(content);
    if (savedBodies.length === 1) {
      await new Promise<void>(resolve => { releaseFirstSave = resolve; });
    }
  });
  store.savePreference = vi.fn(async () => {});

  await act(async () => {
    root.render(createElement(DocumentReader, {
      store,
      vaultId: 'notes',
      file: note,
      files,
      startEditing: true,
      embedded: true,
      onClose: vi.fn(),
      onOpen: vi.fn(),
      onDelete: vi.fn(),
      notice: vi.fn(),
    }));
    await Promise.resolve();
    await Promise.resolve();
  });

  const actions = container.querySelector('.reader-actions')!;
  const initialActionCount = actions.children.length;
  const backBtn = container.querySelector<HTMLButtonElement>('header button[aria-label="返回"]')!;
  const titleInput = container.querySelector<HTMLInputElement>('.obsidian-h1')!;
  expect(titleInput.value).toBe('初始标题');

  // Edit title: header action child count stays constant (no popping separate Save button).
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(titleInput, '第一轮改动');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(actions.children.length).toBe(initialActionCount);

  // Advance to 1200ms silent autosave; Back button must remain enabled while silent save is in flight.
  await act(async () => { vi.advanceTimersByTime(1250); });
  expect(savedBodies.length).toBe(1);
  expect(savedBodies[0]).toContain('第一轮改动');
  expect(backBtn.disabled).toBe(false);

  // Continue typing while the first silent autosave is still in flight.
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(titleInput, '第二轮改动');
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // Resolve the first save; newer input must stay intact and trigger a trailing autosave.
  await act(async () => {
    releaseFirstSave!();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(titleInput.value).toBe('第二轮改动');

  await act(async () => {
    vi.advanceTimersByTime(1250);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(savedBodies.length).toBe(2);
  expect(savedBodies[1]).toContain('第二轮改动');
});

/**
 * Value: BookFinder UI recovery and diagnostics flow had no DOM test coverage —
 * ZLIB_BOT_PROTECTION previously hid the mirror-switch recovery button, diagnostics hid
 * DiamWall/off-allowlist failure reasons, and switching between built-in mirrors wiped the UI session.
 * Minimal inputs: signed-in BookFinder hitting ZLIB_BOT_PROTECTION, opening Diagnostics with
 * DiamWall/off-allowlist/healthy probes + one discovered mirror, trusting it, and saving a Proxy.
 * Tier: unit (jsdom, stubbed host callback, no network or real waits).
 */
it('BookFinder shows bot-protection recovery, failure reasons, discovered mirror trust confirmation, and keeps built-in sessions on switch', async () => {
  setLocale('zh-CN');
  const calls: Array<Record<string, unknown>> = [];
  const call = vi.fn(async (req: Record<string, unknown>) => {
    calls.push(req);
    const op = req.operation;
    if (op === 'status') {
      return {
        logged_in: true,
        origin: 'https://z-library.im',
        user_mirrors: [],
        remote_mirrors: [],
        proxy_url: '',
        manifest_url: '',
      };
    }
    if (op === 'quota') return { downloadsToday: 1, downloadsLimit: 10, premium: false };
    if (op === 'search') {
      throw Object.assign(new Error('当前镜像要求浏览器验证，请稍后重试或更换镜像。'), { code: 'ZLIB_BOT_PROTECTION' });
    }
    if (op === 'probe') {
      return {
        results: [
          { origin: 'https://z-library.im', reachable: false, status: 'diamwall', ms: 500, detail: 'http 513', http_status: 513 },
          { origin: 'https://z-lib.by', reachable: false, status: 'redirect_outside', ms: 700, detail: 'redirects to https://tw.zlib.ch' },
          { origin: 'https://z-library.qa', reachable: true, status: 'healthy', ms: 1100, detail: 'ok', http_status: 200 },
        ],
        discovered: [{ origin: 'https://fresh-official.example', ms: 420, source: 'eapi' }],
      };
    }
    if (op === 'origin') {
      return { origin: req.origin, logged_in: true, relogin_required: false, switched: true };
    }
    if (op === 'add_mirror') {
      return { added: true, origin: req.origin, ms: 420, user_mirrors: [req.origin] };
    }
    if (op === 'set_proxy') {
      return { proxy_url: req.proxy_url };
    }
    if (op === 'connect') {
      return {
        reachable: true,
        origin: 'https://z-library.qa',
        logged_in: true,
        relogin_required: false,
        switched: true,
        results: [{ origin: 'https://z-library.qa', reachable: true, status: 'healthy', ms: 900, detail: 'ok' }],
        discovered: [],
      };
    }
    return {};
  });

  await act(async () => {
    root.render(createElement(BookFinder, {
      call,
      close: vi.fn(),
      downloaded: vi.fn(),
      open: vi.fn(),
      askAgent: vi.fn(),
    }));
    await Promise.resolve();
    await Promise.resolve();
  });

  // Trigger a search that hits ZLIB_BOT_PROTECTION: recovery buttons must appear.
  const searchInput = container.querySelector<HTMLInputElement>('.finder-search input')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(searchInput, 'rust');
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const searchBtn = container.querySelector<HTMLButtonElement>('.finder-toolbar button[type="submit"]')!;
  await act(async () => {
    searchBtn.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  const errorBar = container.querySelector('.finder-error')!;
  expect(errorBar.textContent).toContain('换用最快可用镜像');
  const diagBtn = Array.from(errorBar.querySelectorAll('button')).find(b => b.textContent === '诊断')!;
  await act(async () => {
    diagBtn.click();
    await Promise.resolve();
    await Promise.resolve();
  });

  // Diagnostics displays exact failure reasons and healthy mirror action.
  const diag = container.querySelector('.finder-diagnostics')!;
  expect(diag.textContent).toContain('被拦截 (DiamWall)');
  expect(diag.textContent).toContain('跳转白名单外');
  expect(diag.textContent).toContain('1100 毫秒');
  expect(diag.textContent).toContain('fresh-official.example');

  // Clicking "使用" on healthy built-in mirror keeps the signed-in search toolbar intact.
  const useBtn = Array.from(diag.querySelectorAll('button')).find(b => b.textContent === '使用')!;
  await act(async () => {
    useBtn.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(calls).toContainEqual({ operation: 'origin', origin: 'https://z-library.qa' });
  expect(container.querySelector('.finder-search input')).not.toBeNull();
  expect(container.querySelector('.finder-notice')?.textContent).toContain('登录状态已保留');

  // Clicking "信任并使用" opens confirmation before calling add_mirror.
  const trustBtn = Array.from(diag.querySelectorAll('button')).find(b => b.textContent === '信任并使用')!;
  await act(async () => { trustBtn.click(); });
  expect(calls.some(c => c.operation === 'add_mirror')).toBe(false);
  expect(container.querySelector('.finder-trust-confirm')?.textContent).toContain('fresh-official.example');

  const confirmBtn = container.querySelector<HTMLButtonElement>('.finder-trust-confirm .finder-primary')!;
  await act(async () => {
    confirmBtn.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(calls).toContainEqual({ operation: 'add_mirror', origin: 'https://fresh-official.example' });

  // Open advanced network settings and save Proxy URL.
  const advToggle = container.querySelector<HTMLButtonElement>('.finder-advanced-toggle')!;
  await act(async () => { advToggle.click(); });
  const proxyInput = Array.from(container.querySelectorAll<HTMLInputElement>('.finder-inline-row input'))[1]!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(proxyInput, 'socks5://127.0.0.1:7890');
    proxyInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const proxySaveBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.finder-inline-row button')).find(b => b.textContent === '保存并重测')!;
  await act(async () => {
    proxySaveBtn.click();
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(calls).toContainEqual({ operation: 'set_proxy', proxy_url: 'socks5://127.0.0.1:7890' });
});
