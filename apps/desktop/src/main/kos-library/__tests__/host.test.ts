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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { LibrarySqlService } from '../../cindy-brain/librarySqlService';
import { createLibraryDbCore, type SqliteDatabaseConstructor } from '../../cindy-brain/libraryDbCore';
import { fixture } from '../../../../../../packages/kos-workbench/scripts/fixture';
import { createKosLibrary, type KosLibraryDeps } from '../host';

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
});
