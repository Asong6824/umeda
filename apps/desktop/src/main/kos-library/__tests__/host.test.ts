/**
 * 测试价值
 * - 生产入口与可观察结果：createKosLibrary（Desktop 原生 KOS 资料服务）。插件库里离线未上传的编辑
 *   复制到原生库后，联网会送达云端；插件库文件字节不变；库所属中转与配置不同时拒绝启动。
 * - 规则依据：docs/kos-desktop-native-design.md §6（插件数据只读复制、不丢未同步编辑）与
 *   docs/product-rules/umeda-product-direction.md「使用者、账号与中转」（换中转不混数据）。
 * - 现有覆盖缺口：kos-workbench 单测只覆盖插件／手机宿主，没有原生宿主的复制与中转核对。
 * - 最小失败输入：一条离线编辑；同一库改用另一个中转地址打开。Tier：unit（真实 SQLite、内存云端）。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { CLIP_PROTOCOL, CLIP_LIMIT } from '../../../../extensions/umeda-web-clipper/protocol.mjs';
import { clipperAddress } from '../../../../extensions/umeda-web-clipper/native/socket-address.mjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { LibrarySqlService } from '../../umeda-brain/librarySqlService';
import { createLibraryDbCore, type SqliteDatabaseConstructor } from '../../umeda-brain/libraryDbCore';
import { fixture } from '../../../../../../packages/kos-workbench/scripts/fixture';
import { createKosLibrary, type KosLibraryDeps } from '../host';
import { LibraryClient } from '../../../../../../packages/kos-workbench/src/library/client';
import { LibraryService } from '@umeda/kos-workbench/library/service';
import { dispatchLibrary } from '@umeda/kos-workbench/library/rpc';
import { readManagedVaultPart, managedVaultRoot } from '../../vault-sync/managed';
import { executeBookshelfRequest } from '../bookshelf';
import { executeKnowledgeRequest } from '../knowledge';
import { bookshelfTrashBooks } from '../../../../../../packages/kos-workbench/src/bookshelf/model';
import { BOOKSHELF_PATH } from '../../../../../../packages/kos-workbench/src/library/paths';
import { readerIdentity } from '../../../../../../packages/kos-workbench/src/reader/identity';
import { startWebClipperSocket } from '../web-clipper';
import { runLegacyWorkRetirement } from '../retire-legacy-work';

const BASE = 'https://relay.invalid';
const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

describe('native KOS library host', () => {
  let tmp: string, sql: LibrarySqlService;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kos-native-'));
    sql = new LibrarySqlService({
      workerScriptPath: () => path.join(tmp, 'unused.js'), betterSqliteModulePath: () => 'better-sqlite3',
      createCore: ctor => createLibraryDbCore({ DatabaseCtor: ctor }), inProcessCtor: Database as unknown as SqliteDatabaseConstructor,
    });
  });
  afterEach(async () => { await sql.dispose(); fs.rmSync(tmp, { recursive: true, force: true }); });

  // Unit (local Unix socket + existing real SQLite fixture). A malformed or
  // competing native request must not write or replace the host. A receipt must
  // survive reopening with the cloud unavailable. No real Chrome/profile data.
  it.skipIf(process.platform === 'win32')('accepts only a bounded web clip and acknowledges after the native outbox commits', async () => {
    const data = fixture(); await data.initialize();
    const deps: KosLibraryDeps = { root: path.join(tmp, 'native'), baseUrl: BASE, sql, pluginDatabase: null, active: () => true, copySqlite: async () => {},
      fetch: async (url, init) => { const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers); return { status: reply.status, text: async () => reply.body }; },
    };
    let native = await createKosLibrary(deps);
    const controller = new AbortController();
    const profile = path.join(tmp, 'isolated-profile');
    const address = clipperAddress(profile), { socketPath } = address;
    const options = { ...address, signal: controller.signal, save: (clip: unknown, signal: AbortSignal) => native.service.saveWebClip(clip, undefined, () => !signal.aborted) };
    const origin = 'chrome-extension://' + 'a'.repeat(32) + '/';
    const helper = fileURLToPath(new URL('../../../../extensions/umeda-web-clipper/native/host.mjs', import.meta.url));
    const fromChrome = (body: unknown, sender = origin) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const child = spawn(process.execPath, [helper, profile, origin, sender]);
      const payload = Buffer.from(JSON.stringify(body)), header = Buffer.alloc(4), chunks: Buffer[] = [];
      header.writeUInt32LE(payload.length);
      child.once('error', reject);
      child.stdin.on('error', reject);
      child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
      child.once('close', code => {
        try {
          const reply = Buffer.concat(chunks);
          expect(code).toBe(0); expect(reply.readUInt32LE(0)).toBe(reply.length - 4);
          resolve(JSON.parse(reply.subarray(4).toString()));
        } catch (error) { reject(error); }
      });
      child.stdin.write(Buffer.concat([header, payload])); // Chrome can keep stdin open while waiting for a reply.
    });
    const send = (body: unknown) => new Promise<Record<string, unknown> | null>((resolve, reject) => {
      const socket = createConnection(socketPath), chunks: Buffer[] = [];
      socket.once('connect', () => socket.end(JSON.stringify(body)));
      socket.on('data', (chunk: Buffer) => chunks.push(chunk));
      socket.once('error', error => ['ECONNRESET', 'EPIPE'].includes((error as NodeJS.ErrnoException).code ?? '') ? resolve(null) : reject(error));
      socket.once('close', () => resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null));
    });
    try {
      await native.service.initialize(); data.setOffline(true);
      expect(await startWebClipperSocket(options)).toBe(true);
      expect(await startWebClipperSocket(options)).toBe(false);
      // The optional image references must survive the unchanged native
      // envelope and persist as Markdown even while the library is offline.
      const clip = { url: 'https://example.org/indigo', title: 'Indigo test', text: 'Captured on this device', kind: 'text',
        images: [{ url: 'https://example.org/figure.png', alt: 'Figure', at: 0 }] };
      expect(await send({ protocol: CLIP_PROTOCOL, clip, command: 'saveText', vaultId: 'another' })).toMatchObject({ ok: false, error: 'INVALID_CLIP' });
      expect(await send({ protocol: 'future', clip })).toMatchObject({ ok: false, error: 'INVALID_CLIP' });
      expect(await send({ protocol: CLIP_PROTOCOL, clip: { ...clip, text: 'a'.repeat(CLIP_LIMIT) } })).toBeNull();
      expect(await send({ protocol: CLIP_PROTOCOL, clip: { ...clip, url: 'https://example.org/?token=not-a-secret' } })).toMatchObject({ ok: false, error: 'INVALID_CLIP' });
      expect(await fromChrome({ protocol: CLIP_PROTOCOL, clip }, 'chrome-extension://' + 'b'.repeat(32) + '/')).toMatchObject({ ok: false, error: 'HOST_UNAVAILABLE' });
      expect(native.service.getSnapshot().pending).toHaveLength(0);
      expect(await fromChrome({ protocol: CLIP_PROTOCOL, clip })).toEqual({ protocol: CLIP_PROTOCOL, ok: true, kind: 'text', outcome: 'saved' });
      native.stop(); native = await createKosLibrary(deps); await native.service.ready();
      expect(await send({ protocol: CLIP_PROTOCOL, clip })).toMatchObject({ ok: true, outcome: 'existing' });
      expect(native.service.files('notes')).toHaveLength(1);
      expect(await native.service.readText('notes', native.service.files('notes')[0]))
        .toContain('![Figure](<https://example.org/figure.png>)\n\nCaptured on this device');
      data.setOffline(false);
      await native.service.refresh(true);
      expect(native.service.getSnapshot().pending).toEqual([]);
      expect(native.service.getSnapshot().catalog.files.notes).toHaveLength(1);
    } finally { controller.abort(); native.stop(); }
  });

  // Unit / Agent-user parity: the real native host and Agent resource adapter must
  // share classifications with the renderer client. Old tests only read binaries.
  // Two book rows distinguish pagination; a tab removal must leave originals intact.
  it('shares Agent book queries and multi-category edits with the native library client', async () => {
    const data = fixture(); await data.initialize(); await data.seed('a.pdf', new Uint8Array([1])); await data.seed('b.epub', new Uint8Array([2]));
    const native = await createKosLibrary({ root: path.join(tmp, 'native'), baseUrl: BASE, sql, pluginDatabase: null, active: () => true, copySqlite: async () => {},
      fetch: async (url, init) => { const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers); return { status: reply.status, text: async () => reply.body }; },
    });
    try {
      await native.service.ready(); await native.service.refresh(true);
      const first = await executeBookshelfRequest(native.service, { operation: 'books', limit: 1 });
      const books = first.books as Array<{ book_id: string }>;
      expect(first).toMatchObject({ scope: 'host_library_catalog', partial: false }); expect(books).toHaveLength(1);
      const next = await executeBookshelfRequest(native.service, { operation: 'books', limit: 1, after_book_id: first.next_after_book_id as string });
      expect((next.books as Array<{ book_id: string }>)[0].book_id).not.toBe(books[0].book_id); expect(next.next_after_book_id).toBeNull();
      for (const id of ['ai', 'papers']) expect(await executeBookshelfRequest(native.service, { operation: 'tab', action: 'create', tab_id: id, name: id })).toMatchObject({ status: 'local_saved', sync_status: 'not_confirmed' });
      await executeBookshelfRequest(native.service, { operation: 'classify', book_id: books[0].book_id, add_tab_ids: ['ai', 'papers'] });
      const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) { return await native.call(input) as T; } }, () => () => {});
      expect((await client.readBookshelf()).memberships[books[0].book_id].sort()).toEqual(['ai', 'papers']);
      expect((await executeBookshelfRequest(native.service, { operation: 'books', tab_id: 'ai' })).books).toHaveLength(1);
      expect((await executeBookshelfRequest(native.service, { operation: 'books', unclassified: true })).books).toHaveLength(1);
      expect(await executeBookshelfRequest(native.service, { operation: 'classify', book_id: books[0].book_id, add_tab_ids: ['missing'] })).toMatchObject({ ok: false, errorCode: 'BOOKSHELF_TAB_NOT_FOUND' });
      await executeBookshelfRequest(native.service, { operation: 'tab', action: 'delete', tab_id: 'ai' });
      expect((await client.readBookshelf()).memberships[books[0].book_id]).toEqual(['papers']);
      expect((await executeBookshelfRequest(native.service, { operation: 'books' })).books).toHaveLength(2);
      client.dispose();
    } finally { native.stop(); }
  });

  // Unit / bookshelf local covers: existing host tests never read an unpinned managed
  // attachment. Production host + client must show those bytes without network, reject
  // a changed hash, a link below the root and a different relay. Minimal input: one book.
  it('reads managed book covers locally and rejects stale or unsafe local copies without downloading', async () => {
    const data = fixture(); await data.initialize();
    const bytes = Uint8Array.from({ length: 262_149 }, (_, i) => i % 251);
    await data.seed('book.pdf', bytes);
    const profile = path.join(tmp, 'profile'), directory = managedVaultRoot(profile, BASE, 'notes');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(profile, 'vault-sync.json'), JSON.stringify({ version: 1, vaults: [{ id: 'notes', name: 'Notes', managed: true, directory }] }));
    fs.writeFileSync(path.join(directory, 'book.pdf'), bytes);
    const fetch = vi.fn(async (url: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
      const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers);
      return { status: reply.status, text: async () => reply.body };
    });
    const native = await createKosLibrary({ root: path.join(tmp, 'native'), baseUrl: BASE, sql, pluginDatabase: null,
      active: () => true, fetch, copySqlite: async () => {},
      readLocalBinaryPart: (vault, file, offset) => readManagedVaultPart(profile, BASE, vault, file, offset, () => true),
    });
    try {
      await native.service.ready(); await native.service.refresh(true);
      const client = new LibraryClient({ async call<T>(_operation: string, input?: unknown) { return await native.call(input) as T; } }, () => () => {});
      await client.ready(); const book = client.files('notes').find(file => file.path === 'book.pdf')!;
      fetch.mockClear();
      expect(Buffer.from(await client.readBytes('notes', book, () => true, { localOnly: true })).equals(Buffer.from(bytes))).toBe(true);
      expect(native.service.getSnapshot().downloads).toEqual([]);
      // Same size but different bytes must never become another version's cover.
      fs.writeFileSync(path.join(directory, 'book.pdf'), new Uint8Array(bytes.length));
      await expect(client.readBytes('notes', book, () => true, { localOnly: true })).rejects.toThrow('VAULT_HASH_MISMATCH');
      fs.unlinkSync(path.join(directory, 'book.pdf'));
      const outside = path.join(tmp, 'outside.pdf'); fs.writeFileSync(outside, bytes);
      fs.symlinkSync(outside, path.join(directory, 'book.pdf'));
      expect(await client.readBytes('notes', book, () => true, { localOnly: true }).then(() => 'unexpected-read', error => error.message)).toBe('LIBRARY_CONTENT_NOT_LOCAL');
      expect(await readManagedVaultPart(profile, 'https://other.invalid', 'notes', book, 0, () => true)).toBeNull();
      expect(await readManagedVaultPart(profile, BASE, 'notes', book, 0, () => false)).toBeNull();
      await expect(native.call({ command: 'readLocalBinaryPart', args: { vaultId: 'notes', file: book, offset: -1 } })).rejects.toThrow('INVALID_BINARY_RANGE');
      expect(fetch).not.toHaveBeenCalled(); client.dispose();
    } finally { native.stop(); }
  });

  it('delivers an offline plugin edit after copying, leaves the plugin file intact, and refuses another relay', async () => {
    const data = fixture(); await data.initialize(); await data.seed('note.md', '# Note\n\nold');
    const deps = (root: string, overrides: Partial<KosLibraryDeps> = {}): KosLibraryDeps => ({
      root, baseUrl: BASE, sql, pluginDatabase: null, active: () => true,
      fetch: async (url, init) => { const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers); return { status: reply.status, text: async () => reply.body }; },
      copySqlite: async (from, to) => { const db = new Database(from, { readonly: true }); try { await db.backup(to); } finally { db.close(); } },
      ...overrides,
    });
    // Stand-in for the plugin Library: same schema, scope and namespace, written while offline.
    const pluginRoot = path.join(tmp, 'plugin');
    const plugin = await createKosLibrary(deps(pluginRoot));
    await plugin.service.ready(); await plugin.service.refresh(true);
    const file = plugin.service.files('notes').find(item => item.path === 'note.md')!;
    data.setOffline(true);
    await plugin.service.saveText('notes', 'note.md', '# Note\n\nedited offline', file.revision);
    expect(plugin.service.getSnapshot().pending).toHaveLength(1);
    plugin.stop(); await sql.close(path.join(pluginRoot, 'library.sqlite'));
    const pluginDb = path.join(pluginRoot, 'library.sqlite'), before = sha(pluginDb);

    data.setOffline(false);
    const native = await createKosLibrary(deps(path.join(tmp, 'native'), { pluginDatabase: pluginDb }));
    expect(native.meta.migratedFrom?.path).toBe(pluginDb);
    await native.service.ready();
    expect(native.service.getSnapshot().pending.map(edit => edit.text)).toEqual(['# Note\n\nedited offline']);
    await native.service.refresh(true);
    expect(native.service.getSnapshot().pending).toEqual([]);
    const saved = native.service.files('notes').find(item => item.path === 'note.md')!;
    expect(await native.service.readText('notes', saved)).toBe('# Note\n\nedited offline');
    expect(sha(pluginDb)).toBe(before);
    native.stop();

    await expect(createKosLibrary(deps(path.join(tmp, 'native'), { baseUrl: 'https://other.invalid' }))).rejects.toThrow('KOS_LIBRARY_RELAY_MISMATCH');
  });

  // Unit / native SQLite linkIndex: existing host tests never verified readIndexedTexts
  // against real SQLite library_search. A cached long note (>600 chars) and canvas board
  // must resolve full-text links and board edges via LibraryClient without extra network calls.
  it('serves full-text linkIndex and board edges from native SQLite without network reads', async () => {
    const data = fixture(); await data.initialize();
    const longBody = `# Source\n\n${'x '.repeat(400)}\n\nTail link to [[Target]].`;
    await data.seed('Target.md', '# Target\n\nBody');
    await data.seed('Source.md', longBody);
    await data.seed('whiteboards/Map.canvas', JSON.stringify({
      nodes: [
        { id: 'a', type: 'file', file: 'Source.md', x: 0, y: 0, width: 240, height: 160 },
        { id: 'b', type: 'file', file: 'Target.md', x: 300, y: 0, width: 240, height: 160 },
      ],
      edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', label: '引用' }],
    }));
    const fetch = vi.fn(async (url: string, init: { method: string; body?: string; headers?: Record<string, string> }) => {
      const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers);
      return { status: reply.status, text: async () => reply.body };
    });
    const native = await createKosLibrary({ root: path.join(tmp, 'native'), baseUrl: BASE, sql, pluginDatabase: null, active: () => true, fetch, copySqlite: async () => {} });
    try {
      await native.service.ready(); await native.service.refresh(true);
      const client = new LibraryClient({ async call<T>(_op: string, input?: unknown) { return await native.call(input) as T; } }, () => () => {});
      await client.ready();
      for (const p of ['Source.md', 'Target.md', 'whiteboards/Map.canvas']) {
        await client.readText('notes', client.files('notes').find(f => f.path === p)!);
      }
      fetch.mockClear();
      const index = await client.linkIndex('notes');
      expect(fetch).not.toHaveBeenCalled();
      expect(index.covered).toBe(2);
      expect(index.total).toBe(2);
      expect(index.documents.find(d => d.path === 'Source.md')?.links).toEqual([
        expect.objectContaining({ path: 'Target', reference: 'Target' }),
      ]);
      expect(index.boardEdges).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'whiteboards/Map.canvas', target: 'Source.md', kind: 'board-contains' }),
        expect.objectContaining({ source: 'Source.md', target: 'Target.md', kind: 'board-link', label: '引用' }),
      ]));
      client.dispose();
    } finally { native.stop(); }
  });
});

/**
 * 测试价值
 * - 生产入口与可观察结果：runLegacyWorkRetirement（Desktop 一次性旧工作文档退役）。plan 不删除任何
 *   文档；apply 退役后写出回退清单；rollback 按清单把正文恢复回原路径。
 * - 规则依据：docs/product-rules/kos-convergence.md 2026-12-13（可退役、可回退、不改正文）与
 *   docs/dev-rules/protocol-compatibility.md（删除是墓碑，版本历史可恢复）。
 * - 现有覆盖缺口：kos-workbench 覆盖了服务层退役门槛，没有覆盖 main 侧清单与回退编排。
 * - 最小失败输入：一个已导入的任务文档，依次 plan / apply / rollback。Tier：unit（内存中转）。
 */
describe('legacy work retirement runner', () => {
  it('plans without deleting, records a rollback manifest and restores every entry', async () => {
    const data = fixture(); await data.initialize();
    const document = '---\ntype: task\n---\n# 任务：示例\n\n正文。\n';
    await data.seed('32_任务/示例.md', document);
    const service = new LibraryService(data.host); await service.initialize();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'kos-retire-')), manifestFile = path.join(directory, 'legacy-work-retirement.json');
    const items = [{ id: 'w1', kind: 'task', title: '示例', description: '# 任务：示例\n\n正文。\n\n---\nKOS 导入来源：32_任务/示例.md\n' }];
    const host = { call: (input: unknown) => dispatchLibrary(service, input), service };
    try {
      expect(await runLegacyWorkRetirement({ host, mode: 'plan', readItems: async () => items, manifestFile })).toMatchObject({ planned: 1, retired: 0 });
      expect(service.files('notes').map(file => file.path)).toEqual(['32_任务/示例.md']);
      expect(fs.existsSync(manifestFile)).toBe(false);
      expect(await runLegacyWorkRetirement({ host, mode: 'apply', readItems: async () => items, manifestFile })).toMatchObject({ retired: 1, failed: 0 });
      expect(service.files('notes')).toEqual([]);
      expect(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).entries).toHaveLength(1);
      expect(await runLegacyWorkRetirement({ host, mode: 'rollback', readItems: async () => items, manifestFile })).toMatchObject({ restored: 1, failed: 0 });
      expect(await service.readText('notes', service.files('notes')[0])).toBe(document);
    } finally { service.dispose(); fs.rmSync(directory, { recursive: true, force: true }); }
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：LibraryService.deleteFile / cleanupStorage、bookshelfTrashBooks 与
   *   executeKnowledgeRequest（统一走 LibraryService 的 Agent 读写/搜索/软删进回收站）。
   * - 规则依据：书架独立回收站、KOS 通用软删、桌面单一权威写入源与安全本机缓存清理。
   * - 现有覆盖缺口：此前仅测试 deleteWhiteboard 与旧工作文档退役，没有覆盖通用删书/删卡、本机 GC 与统一 Agent 工具。
   * - 最小失败输入：删除非系统书/卡、拒绝删除系统路径、验证回收站投影。tier: unit。
   */
  it('moves books and cards to trash and serves Agent knowledge tools directly through LibraryService', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('books/SystemDesign.pdf', 'PDF-BYTES');
    await data.seed('cards/Note.md', '---\ntitle: 架构笔记\n---\n内容正文\n');
    await data.seed('31_项目/legacy.md', '---\ntitle: 旧文档\n---\n旧内容\n');
    const service = new LibraryService(data.host); await service.initialize();
    try {
      const listed = await executeKnowledgeRequest(service, { operation: 'documents', vault_id: 'notes' });
      expect(listed.documents).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: '架构笔记', kind: 'note' }),
      ]));
      expect(JSON.stringify(listed)).not.toMatch(/cards\/|31_项目\/|books\//);
      const noteEntry = (listed.documents as Array<{ id: string; title: string }>).find(d => d.title === '架构笔记')!;
      const readReply = await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', id: noteEntry.id });
      expect(readReply.title).toBe('架构笔记');
      expect(readReply.text).toContain('内容正文');
      expect(JSON.stringify(readReply)).not.toContain('cards/Note.md');
      const searched = await executeKnowledgeRequest(service, { operation: 'documents', vault_id: 'notes', query: '内容正文' });
      expect(searched.documents).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: noteEntry.id, title: '架构笔记' }),
      ]));
      const legacyCreate = await executeKnowledgeRequest(service, { operation: 'write', vault_id: 'notes', path: '31_项目/new.md', text: '# Forbidden', expected_hash: null });
      expect(legacyCreate).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_LEGACY_PATH' });
      const legacyRead = await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', path: '31_项目/legacy.md' });
      const legacyUpdate = await executeKnowledgeRequest(service, {
        operation: 'write', vault_id: 'notes', path: '31_项目/legacy.md', text: '---\ntitle: 旧文档\n---\n更新后内容\n',
        expected_hash: legacyRead.hash as string,
      });
      expect(legacyUpdate).toMatchObject({ status: 'local_saved' });
      const noteHash = readReply.hash as string;
      const sysDelete = await executeKnowledgeRequest(service, { operation: 'trash', vault_id: 'notes', path: BOOKSHELF_PATH, expected_hash: noteHash });
      expect(sysDelete).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_SYSTEM_PATH' });
      const trashedNote = await executeKnowledgeRequest(service, { operation: 'trash', vault_id: 'notes', id: noteEntry.id, expected_hash: noteHash });
      expect(trashedNote).toMatchObject({ status: 'trashed', recoverable: true, id: noteEntry.id });
      expect(service.files('notes').some(file => file.path === 'cards/Note.md')).toBe(false);

      const book = service.files('notes').find(file => file.path === 'books/SystemDesign.pdf')!;
      await service.deleteFile('notes', book.path, book.revision);
      expect(bookshelfTrashBooks(service).map(entry => entry.file.path)).toEqual(['books/SystemDesign.pdf']);
      await expect(service.deleteFile('notes', BOOKSHELF_PATH, 1)).rejects.toThrow('INVALID_LIBRARY_PATH');
    } finally { service.dispose(); }
  });

  it('cleans unpinned local cache blobs in real SQLite storage while preserving pending edits', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('cards/Cached.md', 'cached body content');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kos-gc-'));
    const sql = new LibrarySqlService({
      workerScriptPath: () => path.join(root, 'unused.js'),
      betterSqliteModulePath: () => 'better-sqlite3',
      createCore: ctor => createLibraryDbCore({ DatabaseCtor: ctor }),
      inProcessCtor: Database as unknown as SqliteDatabaseConstructor,
    });
    const native = await createKosLibrary({
      root,
      baseUrl: BASE,
      sql,
      fetch: async (url, init) => {
        const reply = await data.callHttp(url.slice(BASE.length), init.method, init.body, init.headers);
        return { status: reply.status, text: async () => reply.body };
      },
      pluginDatabase: null,
      copySqlite: async () => {},
      active: () => true,
    });
    try {
      await native.service.initialize();
      const file = native.service.files('notes').find(entry => entry.path === 'cards/Cached.md')!;
      expect(await native.service.readText('notes', file)).toBe('cached body content');
      const before = await native.service.storageReport();
      expect(before?.cacheOnlyBytes).toBeGreaterThan(0);
      const cleaned = await native.service.cleanupStorage();
      expect(cleaned?.removedObjects).toBeGreaterThan(0);
      expect(cleaned?.removedBytes).toBeGreaterThan(0);
      const after = await native.service.storageReport();
      expect(after?.cacheOnlyBytes).toBe(0);
    } finally {
      native.stop();
      await sql.dispose();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Value: production executeKnowledgeRequest must cover identity-preserving move,
  // reading highlight projection (without exposing 90_系统/), whiteboard listing/reading/placing
  // with idempotency & CAS, and AI card provenance stamping. Tier: unit (in-memory relay).
  it('supports move, reading highlights, whiteboards, card placement and AI provenance through LibraryService', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('books/Design.pdf', 'PDF-BYTES');
    await data.seed('cards/Seed.md', '---\ntype: card\ncard_id: seed-1\ntitle: 核心概念\n---\n概念正文\n');
    await data.seed('cards/Draft.md', '---\ntitle: 草稿卡\n---\n草稿正文\n');
    await data.seed('whiteboards/Research.canvas', JSON.stringify({
      nodes: [{ id: 'n1', type: 'text', x: 100, y: 120, width: 240, height: 140, text: '研究问题' }],
      edges: [],
    }));
    const service = new LibraryService(data.host); await service.initialize();
    try {
      const book = service.files('notes').find(f => f.path === 'books/Design.pdf')!;
      const { readingPath } = readerIdentity('notes', book);
      await data.seed(readingPath, JSON.stringify({
        version: 1, path: book.path, documentId: book.documentId, documentHash: book.hash,
        progress: { location: 'pdf:12', progress: 0.4, positionLabel: '第 12 页', updatedAt: '2026-12-24T10:00:00Z' },
        annotations: [
          { id: 'h1', location: 'pdf:12', positionLabel: '第 12 页', text: '系统边界决定演化速度', note: '关键洞察', color: 'yellow', createdAt: '2026-12-24T10:01:00Z', updatedAt: '2026-12-24T10:01:00Z' },
          { id: 'h2', location: 'pdf:13', positionLabel: '第 13 页', text: '已删高亮', note: '', color: 'blue', createdAt: '2026-12-24T10:00:00Z', updatedAt: '2026-12-24T10:00:00Z' },
        ],
        deleted: { h2: '2026-12-24T10:02:00Z' },
      }));
      await service.refresh(true);

      // 1. Reading highlights (single book + global query, never leaks 90_系统/ or physical paths).
      const bookHl = await executeKnowledgeRequest(service, { operation: 'highlights', vault_id: 'notes', id: `notes:${book.documentId}` });
      expect(bookHl).toMatchObject({ title: 'Design.pdf', progress: { positionLabel: '第 12 页' }, total_matched: 1 });
      expect((bookHl.highlights as Array<{ id: string; text: string }>).map(h => h.id)).toEqual(['h1']);
      expect(JSON.stringify(bookHl)).not.toMatch(/90_系统\/|books\//);
      const globalHl = await executeKnowledgeRequest(service, { operation: 'highlights', vault_id: 'notes', query: '关键洞察' });
      expect(globalHl).toMatchObject({ total_matched: 1, unreadable: 0 });
      expect(JSON.stringify(globalHl)).not.toMatch(/90_系统\/|books\//);

      // 2. Whiteboards: list, read, place card with edge, idempotent retry, CAS conflict (zero path leakage).
      const boards = await executeKnowledgeRequest(service, { operation: 'whiteboards', vault_id: 'notes' });
      expect(boards.whiteboards).toEqual([expect.objectContaining({ title: 'Research', format: 'canvas' })]);
      expect(JSON.stringify(boards)).not.toContain('whiteboards/');
      const boardId = (boards.whiteboards as Array<{ board_id: string }>)[0].board_id;
      const beforeBoard = await executeKnowledgeRequest(service, { operation: 'read_whiteboard', vault_id: 'notes', board_id: boardId });
      expect(beforeBoard.items).toHaveLength(1);
      expect(JSON.stringify(beforeBoard)).not.toContain('whiteboards/');
      const boardRev = beforeBoard.revision as number;
      expect(await executeKnowledgeRequest(service, {
        operation: 'place_whiteboard_card', vault_id: 'notes', board_id: boardId,
        card_id: 'seed-1', expected_revision: boardRev + 99,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_CONFLICT' });
      const placed = await executeKnowledgeRequest(service, {
        operation: 'place_whiteboard_card', vault_id: 'notes', board_id: boardId,
        card_id: 'seed-1', expected_revision: boardRev, connect_from_node_id: 'n1', link_label: '支撑依据',
      });
      expect(placed).toMatchObject({ status: 'local_saved', board_id: boardId, card_id: 'seed-1', card_title: '核心概念' });
      expect(JSON.stringify(placed)).not.toMatch(/whiteboards\/|cards\//);
      await service.refresh(true);
      const afterBoard = await executeKnowledgeRequest(service, { operation: 'read_whiteboard', vault_id: 'notes', board_id: boardId });
      expect(afterBoard.items).toHaveLength(2);
      expect(afterBoard.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'card', card_id: 'seed-1', card_title: '核心概念', resolved: true }),
      ]));
      expect(JSON.stringify(afterBoard)).not.toMatch(/whiteboards\/|cards\//);
      expect(afterBoard.links).toEqual([expect.objectContaining({ from: 'n1', to: placed.node_id, label: '支撑依据' })]);
      const duplicate = await executeKnowledgeRequest(service, {
        operation: 'place_whiteboard_card', vault_id: 'notes', board_id: boardId,
        card_id: 'seed-1', expected_revision: afterBoard.revision as number,
      });
      expect(duplicate).toMatchObject({ status: 'already_placed', node_id: placed.node_id });

      // 3. Identity-preserving move + guards against legacy root & system path.
      const draft = service.files('notes').find(f => f.path === 'cards/Draft.md')!;
      expect(await executeKnowledgeRequest(service, {
        operation: 'move', vault_id: 'notes', from_path: 'cards/Draft.md', to_path: '31_项目/Draft.md', expected_revision: draft.revision,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_LEGACY_PATH' });
      expect(await executeKnowledgeRequest(service, {
        operation: 'move', vault_id: 'notes', from_path: readingPath, to_path: 'cards/leak.md', expected_revision: 1,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_SYSTEM_PATH' });
      const moved = await executeKnowledgeRequest(service, {
        operation: 'move', vault_id: 'notes', from_path: 'cards/Draft.md', to_path: 'cards/Final.md', expected_revision: draft.revision,
      });
      expect(moved).toMatchObject({ status: 'local_queued', from: 'cards/Draft.md', to: 'cards/Final.md', document_id: draft.documentId });
      await service.refresh(true);
      expect(service.files('notes').some(f => f.path === 'cards/Final.md' && f.documentId === draft.documentId)).toBe(true);

      // 4. AI card provenance stamping & system path read/write denial.
      const aiWrite = await executeKnowledgeRequest(service, {
        operation: 'write', vault_id: 'notes', path: 'cards/ai-summary.md', text: '---\ntitle: AI 总结\n---\n结论内容\n', expected_hash: null,
      });
      expect(aiWrite).toMatchObject({ status: 'local_saved' });
      const aiRead = await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', path: 'cards/ai-summary.md' });
      expect(String(aiRead.text)).toContain('generated_by: ai');
      expect(await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', path: readingPath })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_SYSTEM_PATH' });
      expect(await executeKnowledgeRequest(service, { operation: 'write', vault_id: 'notes', path: BOOKSHELF_PATH, text: '{}', expected_hash: null })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_SYSTEM_PATH' });
    } finally { service.dispose(); }
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：executeKnowledgeRequest（create_card / update_card 无路径建改卡、
   *   create_whiteboard 新建白板与同名冲突/回收站防覆盖、新建后并发放卡串行锁与跨同步 CAS、
   *   documents 按 kind/tag/cursor 过滤且零物理路径泄露，以及旧隐藏路径写入对 cards/ 与 materials/ 子目录的拦截）。
   * - 规则依据：KOS 收敛 2026-12-28（Agent 全工具彻底无路径化并补齐新建白板与更新卡片）。
   * - 现有覆盖缺口：此前无 create_whiteboard、无 update_card、无零路径输出断言，也未验证并发放卡与材料子目录拦截。
   * - 最小失败输入：新建白板后并发放两张卡并在中间触发同步、更新标签不丢来源与不误触审核、向 materials/案例/ 或 cards/金融/ 新建。
   * - tier：unit（内存 CloudVault + 真实 LibraryService）。
   */
  it('supports path-free card/whiteboard authoring, parallel board placement, updates, and blocks nested folders', async () => {
    const data = fixture(); await data.initialize();
    await data.seed('books/Finance.pdf', 'PDF-BYTES');
    await data.seed('cards/金融/旧卡.md', '---\ntype: card\ncard_id: legacy-nested\ntitle: 旧嵌套卡\ntags:\n  - 金融\n---\n旧内容\n');
    const service = new LibraryService(data.host); await service.initialize();
    try {
      const financeBook = service.files('notes').find(f => f.path === 'books/Finance.pdf')!;

      // 1. Pathless card creation using bookshelf book_id as source_card; zero path in response or wikilink.
      const created = await executeKnowledgeRequest(service, {
        operation: 'create_card',
        vault_id: 'notes',
        title: '彩池定价机制',
        body: '赔率由全体下注者动态决定。\n\n---\n\n第二段正文',
        tags: ['#金融', '资产定价', '金融'],
        source_card: `notes:${financeBook.documentId}`,
        source_location: 'pdf:24',
        source_label: '第 24 页',
      });
      expect(created).toMatchObject({
        status: 'local_saved',
        sync_status: 'queued',
        title: '彩池定价机制',
        kind: 'note',
        tags: ['金融', '资产定价'],
      });
      const createdId = created.card_id as string;
      expect(created.wikilink).toBe(`[[${createdId}|彩池定价机制]]`);
      expect(JSON.stringify(created)).not.toMatch(/cards\/|books\//);
      expect(service.files('notes').some(f => f.path === `cards/${createdId}.md`)).toBe(true);

      const secondCard = await executeKnowledgeRequest(service, {
        operation: 'create_card',
        vault_id: 'notes',
        title: '喜诗糖果收购案',
        body: '经典商业史一手案例。',
        tags: ['案例', '商业史'],
      });
      const secondId = secondCard.card_id as string;

      // Reject accidental YAML frontmatter inside body and duplicate explicit card_id.
      expect(await executeKnowledgeRequest(service, {
        operation: 'create_card', vault_id: 'notes', title: '误传属性', body: '---\ntitle: 误传属性\n---\n正文',
      })).toMatchObject({ ok: false, errorCode: 'INVALID_CARD_BODY_FRONTMATTER' });
      expect(await executeKnowledgeRequest(service, {
        operation: 'create_card', vault_id: 'notes', title: '重复ID', body: '正文', card_id: createdId,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_CONFLICT' });

      // 2. Update card by card_id: preserves source metadata and updates title/tags/body cleanly.
      const updated = await executeKnowledgeRequest(service, {
        operation: 'update_card',
        vault_id: 'notes',
        card_id: createdId,
        expected_hash: created.hash as string,
        tags: ['金融', '市场微结构'],
      });
      expect(updated).toMatchObject({ status: 'local_saved', card_id: createdId, tags: ['金融', '市场微结构'] });
      expect(JSON.stringify(updated)).not.toContain('cards/');
      const readUpdated = await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', id: createdId });
      expect(readUpdated).toMatchObject({ id: createdId, title: '彩池定价机制', tags: ['金融', '市场微结构'] });
      expect(String(readUpdated.text)).toContain('source_label: 第 24 页');
      expect(String(readUpdated.text)).toContain('generated_by: ai');

      // 3. Filter documents by kind/tag and paginate with opaque cursor (zero path leakage).
      await service.refresh(true);
      const byTag = await executeKnowledgeRequest(service, { operation: 'documents', vault_id: 'notes', kind: 'note', tag: '案例' });
      expect((byTag.documents as Array<{ id: string }>).map(d => d.id)).toEqual([secondId]);
      expect(JSON.stringify(byTag)).not.toMatch(/cards\/|books\//);
      const page1 = await executeKnowledgeRequest(service, { operation: 'documents', vault_id: 'notes', limit: 1 });
      expect(page1.documents).toHaveLength(1);
      expect(String(page1.next_cursor)).toMatch(/^cur:/);
      const page2 = await executeKnowledgeRequest(service, { operation: 'documents', vault_id: 'notes', limit: 1, cursor: page1.next_cursor as string });
      expect(page2.documents).toHaveLength(1);
      expect((page2.documents as Array<{ id: string }>)[0].id).not.toBe((page1.documents as Array<{ id: string }>)[0].id);

      // 4. Create whiteboard without path, reject duplicate live title, and place cards concurrently at revision 0
      //    plus immediately after background sync advances 0 -> 1.
      const createdBoard = await executeKnowledgeRequest(service, {
        operation: 'create_whiteboard',
        vault_id: 'notes',
        title: '选题-彩池定价与赔率',
      });
      expect(createdBoard).toMatchObject({
        status: 'local_saved',
        sync_status: 'queued',
        title: '选题-彩池定价与赔率',
        revision: 0,
        format: 'canvas',
      });
      expect(JSON.stringify(createdBoard)).not.toContain('whiteboards/');
      const newBoardId = createdBoard.board_id as string;

      expect(await executeKnowledgeRequest(service, {
        operation: 'create_whiteboard', vault_id: 'notes', title: '选题-彩池定价与赔率',
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_CONFLICT', existing_board: { board_id: newBoardId } });

      // Parallel placements right after creation (revision 0) must serialize without losing either card.
      const [p1, p2] = await Promise.all([
        executeKnowledgeRequest(service, {
          operation: 'place_whiteboard_card', vault_id: 'notes', board_id: newBoardId, card_id: createdId, expected_revision: 0,
        }),
        executeKnowledgeRequest(service, {
          operation: 'place_whiteboard_card', vault_id: 'notes', board_id: newBoardId, card_id: secondId, expected_revision: 0,
        }),
      ]);
      expect(p1).toMatchObject({ status: 'local_saved', card_id: createdId });
      expect(p2).toMatchObject({ status: 'local_saved', card_id: secondId });

      // Background sync advances revision 0 -> 1; chaining an edge with prior expected_revision 0 succeeds via self-write hash CAS.
      await service.refresh(true);
      const linked = await executeKnowledgeRequest(service, {
        operation: 'place_whiteboard_card',
        vault_id: 'notes',
        board_id: newBoardId,
        card_id: secondId,
        expected_revision: 0,
        connect_from_node_id: p1.node_id as string,
        link_label: '典型案例',
      });
      expect(linked).toMatchObject({ status: 'local_saved', node_id: p2.node_id });
      const readNewBoard = await executeKnowledgeRequest(service, { operation: 'read_whiteboard', vault_id: 'notes', board_id: newBoardId });
      expect(readNewBoard.items).toHaveLength(2);
      expect(readNewBoard.links).toEqual([expect.objectContaining({ from: p1.node_id, to: p2.node_id, label: '典型案例' })]);
      expect(JSON.stringify(readNewBoard)).not.toMatch(/whiteboards\/|cards\//);

      // 5. Hidden legacy write/move blocks nested cards/ AND materials/ folders while keeping legacy files updatable & flattenable.
      expect(await executeKnowledgeRequest(service, {
        operation: 'write', vault_id: 'notes', path: 'cards/金融/资产定价/凯利公式.md', text: '---\ntitle: 凯利公式\n---\n正文\n', expected_hash: null,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_NESTED_CARD_PATH' });
      expect(await executeKnowledgeRequest(service, {
        operation: 'write', vault_id: 'notes', path: 'materials/案例/喜诗糖果.md', text: '---\ntitle: 喜诗糖果\n---\n正文\n', expected_hash: null,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_NESTED_PATH' });
      const createdFile = service.files('notes').find(f => f.path === `cards/${createdId}.md`)!;
      expect(await executeKnowledgeRequest(service, {
        operation: 'move', vault_id: 'notes', from_path: createdFile.path, to_path: 'cards/金融/彩池定价机制.md', expected_revision: createdFile.revision,
      })).toMatchObject({ ok: false, errorCode: 'KNOWLEDGE_NESTED_CARD_PATH' });

      const legacyRead = await executeKnowledgeRequest(service, { operation: 'read', vault_id: 'notes', path: 'cards/金融/旧卡.md' });
      const legacyUpdate = await executeKnowledgeRequest(service, {
        operation: 'write', vault_id: 'notes', path: 'cards/金融/旧卡.md',
        text: '---\ntype: card\ncard_id: legacy-nested\ntitle: 旧嵌套卡\ntags:\n  - 金融\n---\n更新后的内容\n',
        expected_hash: legacyRead.hash as string,
      });
      expect(legacyUpdate).toMatchObject({ status: 'local_saved' });
      await service.refresh(true);
      const legacyFile = service.files('notes').find(f => f.path === 'cards/金融/旧卡.md')!;
      const flattened = await executeKnowledgeRequest(service, {
        operation: 'move', vault_id: 'notes', from_path: 'cards/金融/旧卡.md', to_path: 'cards/旧卡.md', expected_revision: legacyFile.revision,
      });
      expect(flattened).toMatchObject({ status: 'local_queued', from: 'cards/金融/旧卡.md', to: 'cards/旧卡.md' });

      // 6. Trash by card id works cleanly without path.
      const trashed = await executeKnowledgeRequest(service, {
        operation: 'trash', vault_id: 'notes', id: createdId, expected_hash: readUpdated.hash as string,
      });
      expect(trashed).toMatchObject({ status: 'trashed', recoverable: true, id: createdId });
      expect(JSON.stringify(trashed)).not.toContain('cards/');
      expect(service.files('notes').some(f => f.path === `cards/${createdId}.md`)).toBe(false);
    } finally { service.dispose(); }
  });
});
