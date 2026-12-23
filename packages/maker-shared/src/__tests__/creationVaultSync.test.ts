/**
 * 测试价值
 * - 生产入口与可观察结果：CreationStudioStore + syncCreationVault 跨端同步契约：
 *   1. Bijective Vault 路径编码（支持含 `/`、`~`、中文、点号的 ID 且满足 Vault 路径安全规则）；
 *   2. Markdown + YAML frontmatter 模板与 JSON 作品/指标/资产往返序列化；
 *   3. 双端离线写入与 409 冲突合并：指标快照按 id 无损并集、作品与分发合并保留 Mac 实体路径、
 *      模板正文冲突自动保留 Conflict Copy 不静默丢文稿；
 *   4. 存量本地记录首次接入同步自动 seed 上传、删除跨端传播及删除模板后作品解绑同步。
 * - 规则依据：docs/dev-rules/umeda-client-architecture.md、docs/dev-rules/server-channel-review.md。
 * - 现有覆盖缺口：Creation Studio 此前仅单机 SQLite，无多端 CloudVault 同步及冲突合并覆盖。
 * - 最小失败输入：两台设备对同一作品分别补录指标快照或编辑模板正文后同步，若发生覆盖丢数据或 409 死循环即失败。
 * - tier：unit（内存 SQLite mock + 内存 CloudVault CAS 模拟器，无真实网络或磁盘 IO）。
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CreationStudioStore,
  decodeCreationFileKey,
  encodeCreationFileKey,
  parseCreationVaultPath,
  type CreationSqlPort,
  type CreationSqlResult,
} from '../creationStore';
import {
  CREATION_SYNC_VAULT_ID,
  parseTemplateMarkdown,
  serializeTemplateMarkdown,
  syncCreationVault,
  type CreationVaultFileMeta,
  type CreationVaultTransport,
} from '../creationVaultSync';

/** Minimal in-memory CloudVault server with exact CAS (`baseRevision`) semantics. */
class MockCloudVault implements CreationVaultTransport {
  readonly vaults = new Map<string, string>();
  private revision = 0;
  private readonly files = new Map<string, { meta: CreationVaultFileMeta; bytes: Uint8Array }>();
  private readonly history = new Map<string, Uint8Array>();

  async register(info: { id: string; name: string }): Promise<void> {
    this.vaults.set(info.id, info.name);
  }

  async changes(_id: string, after = 0) {
    const matching = [...this.files.values()]
      .map((entry) => entry.meta)
      .filter((meta) => meta.revision > after)
      .sort((a, b) => a.revision - b.revision);
    return {
      files: matching,
      cursor: matching.length > 0 ? matching[matching.length - 1].revision : after,
      more: false,
    };
  }

  async read(_id: string, file: CreationVaultFileMeta): Promise<Uint8Array> {
    const bytes = this.history.get(`${file.path}@${file.revision}`);
    if (!bytes) throw Object.assign(new Error('NOT_FOUND'), { status: 404 });
    return new Uint8Array(bytes);
  }

  async write(_id: string, path: string, bytes: Uint8Array, baseRevision: number): Promise<CreationVaultFileMeta> {
    const current = this.files.get(path);
    const currentRev = current?.meta.revision ?? 0;
    if (currentRev !== baseRevision) {
      throw Object.assign(new Error('VAULT_SYNC_HTTP_409'), { status: 409 });
    }
    this.revision += 1;
    const hash = createHash('sha256').update(bytes).digest('hex');
    const copy = new Uint8Array(bytes);
    const meta: CreationVaultFileMeta = {
      path,
      revision: this.revision,
      hash,
      size: copy.byteLength,
      modifiedAt: Date.now(),
      deleted: false,
    };
    this.files.set(path, { meta, bytes: copy });
    this.history.set(`${path}@${meta.revision}`, copy);
    return meta;
  }

  async remove(_id: string, path: string, baseRevision: number): Promise<CreationVaultFileMeta> {
    const current = this.files.get(path);
    if (!current || current.meta.deleted) {
      throw Object.assign(new Error('VAULT_SYNC_HTTP_404'), { status: 404 });
    }
    if (current.meta.revision !== baseRevision) {
      throw Object.assign(new Error('VAULT_SYNC_HTTP_409'), { status: 409 });
    }
    this.revision += 1;
    const meta: CreationVaultFileMeta = {
      path,
      revision: this.revision,
      hash: null,
      size: 0,
      modifiedAt: Date.now(),
      deleted: true,
    };
    this.files.set(path, { meta, bytes: new Uint8Array() });
    return meta;
  }

  snapshotPaths(): string[] {
    return [...this.files.values()].filter((f) => !f.meta.deleted).map((f) => f.meta.path).sort();
  }
}

/**
 * Uses node:sqlite (built into Node 22) for fast zero-native-addon real SQLite testing in maker-shared.
 */
async function createNodeSqlitePort(): Promise<CreationSqlPort> {
  const { DatabaseSync } = await import('node:sqlite');
  const dbs = new Map<string, InstanceType<typeof DatabaseSync>>();
  const getDb = (dbPath: string) => {
    let db = dbs.get(dbPath);
    if (!db) {
      db = new DatabaseSync(':memory:');
      dbs.set(dbPath, db);
    }
    return db;
  };
  const runOne = (db: InstanceType<typeof DatabaseSync>, sql: string, params: unknown[] = []): CreationSqlResult => {
    const stmt = db.prepare(sql);
    const upper = sql.trimStart().toUpperCase();
    const bind = params as Array<string | number | bigint | Uint8Array | null>;
    if (upper.startsWith('SELECT') || upper.startsWith('WITH') || upper.startsWith('PRAGMA')) {
      return { ok: true, rows: stmt.all(...bind) };
    }
    stmt.run(...bind);
    return { ok: true };
  };
  return {
    async open(dbPath) {
      getDb(dbPath);
      return { ok: true };
    },
    async exec(dbPath, sql, params = []) {
      return runOne(getDb(dbPath), sql, params);
    },
    async batch(dbPath, statements) {
      const db = getDb(dbPath);
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const st of statements) runOne(db, st.sql, st.params ?? []);
        db.exec('COMMIT');
        return { ok: true };
      } catch (err) {
        db.exec('ROLLBACK');
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    async migrate(dbPath, targetVersion, steps) {
      const db = getDb(dbPath);
      const current = Number((db.prepare('PRAGMA user_version').get() as { user_version?: number })?.user_version ?? 0);
      for (const step of steps) {
        if (step.toVersion > current && step.toVersion <= targetVersion) {
          db.exec('BEGIN IMMEDIATE');
          try {
            for (const s of step.sql) db.exec(s);
            db.exec(`PRAGMA user_version = ${step.toVersion}`);
            db.exec('COMMIT');
          } catch (err) {
            db.exec('ROLLBACK');
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
        }
      }
      return { ok: true };
    },
  };
}

async function makeStore(name: string, nowFn: () => number, device: string) {
  const sql = await createNodeSqlitePort();
  let seq = 0;
  return new CreationStudioStore({
    databasePath: `${name}.sqlite`,
    sql,
    now: nowFn,
    deviceHint: () => device,
    randomId: () => `${name}-${++seq}`.padEnd(16, '0'),
  });
}

async function converge(store: CreationStudioStore, vault: MockCloudVault, scope: string, nowFn: () => number) {
  for (let i = 0; i < 6; i += 1) {
    const more = await syncCreationVault({
      scope,
      store,
      vault,
      current: () => true,
      now: nowFn,
    });
    if (!more) return;
  }
  throw new Error('sync did not converge within 6 passes');
}

describe('creationVaultSync', () => {
  it('encodes and decodes tricky entity IDs into safe Vault paths losslessly', () => {
    const ids = ['naval/ep01', 'series~a/v2.1', '.hidden.sqlite', '中文系列/第一期 2026', 'work_abc-123'];
    for (const id of ids) {
      const encoded = encodeCreationFileKey(id);
      expect(encoded).not.toMatch(/[/\\.]|^$/);
      expect(decodeCreationFileKey(encoded)).toBe(id);

      const workParsed = parseCreationVaultPath(`works/${encoded}.json`);
      expect(workParsed).toEqual({ entityKind: 'work', entityId: id });
      const tplParsed = parseCreationVaultPath(`templates/${encoded}.md`);
      expect(tplParsed).toEqual({ entityKind: 'template', entityId: id });
    }
  });

  it('round-trips templates cleanly as Markdown with YAML frontmatter', () => {
    const tpl = {
      id: 'naval/v3',
      kind: 'video',
      series_id: 'naval',
      series_title: '纳瓦尔宝典',
      version: 'V3',
      title: '黄金 5 秒: 反差开场',
      summary: '开头去掉"今天我们来聊"',
      content_md: '## Hook (0-5s)\n\n- 零术语开场\n- 引用 [[纳瓦尔笔记]]\n',
      parent_template_id: 'naval/v2',
      status: 'active' as const,
      tags: ['hook', 'naval'],
      knowledge_links: [{ vault_id: 'umeda-default', path: 'cards/hook.md', title: 'Hook' }],
      meta: { duration_sec: 360 },
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_100_000,
    };
    const bytes = serializeTemplateMarkdown(tpl);
    const decoded = new TextDecoder().decode(bytes);
    expect(decoded.startsWith('---\n')).toBe(true);
    expect(decoded).toContain('## Hook (0-5s)');
    expect(parseTemplateMarkdown(bytes, 'fallback')).toEqual(tpl);
  });

  it('syncs works, templates, assets, publications, metrics, and deletes across Mac and iPhone', async () => {
    let clock = 1_700_000_000_000;
    const now = () => (clock += 1000);
    const scope = 'https://umeda.example|relay-1';
    const vault = new MockCloudVault();
    const mac = await makeStore('mac', now, 'MacBook Pro');
    const iphone = await makeStore('iphone', now, 'iPhone 16 Pro');

    // Mac creates template, asset, work, publication, and metric snapshot
    await mac.upsertTemplate({
      id: 'naval/v2',
      kind: 'video',
      series_id: 'naval',
      series_title: '纳瓦尔宝典',
      version: 'V2',
      title: '双画布标准版',
      content_md: '# V2 Blueprint\n- 5s hook',
    });
    await mac.upsertAsset({
      id: 'asset-voice-1',
      kind: 'voice',
      title: 'Sulafat 音色',
      local_path: '/Users/asong/voices/sulafat.wav',
      device_hint: 'MacBook Pro',
    });
    await mac.upsertWork({
      id: 'naval/ep01',
      kind: 'video',
      series_id: 'naval',
      series_title: '纳瓦尔宝典',
      slug: 'ep01',
      title: '财富不等于金钱',
      stage: 'published',
      template_id: 'naval/v2',
      artifacts: [
        { id: 'art-mp4', role: 'video', label: '成片', path: '/Users/asong/Videos/ep01.mp4', device_hint: 'MacBook Pro' },
      ],
    });
    const pub = await mac.upsertPublication({
      id: 'pub-douyin-1',
      work_id: 'naval/ep01',
      platform: 'douyin',
      status: 'published',
      platform_title: '为什么努力打工很难变富？',
      published_at: clock - 24 * 3_600_000,
    });
    await mac.recordMetrics([{ publication_id: pub.id, views: 1200, likes: 55, source: 'agent_capture' }]);

    await converge(mac, vault, scope, now);
    expect(vault.vaults.get(CREATION_SYNC_VAULT_ID)).toBe('Umeda Creation');
    expect(vault.snapshotPaths()).toEqual([
      'assets/asset-voice-1.json',
      'metrics/naval~2fep01.json',
      'templates/naval~2fv2.md',
      'works/naval~2fep01.json',
    ]);

    // iPhone pulls everything cleanly
    await converge(iphone, vault, scope, now);
    const phoneDetail = await iphone.getWork('naval/ep01');
    expect(phoneDetail?.work.title).toBe('财富不等于金钱');
    expect(phoneDetail?.work.artifacts[0]).toMatchObject({ path: '/Users/asong/Videos/ep01.mp4', device_hint: 'MacBook Pro' });
    expect(phoneDetail?.publications).toHaveLength(1);
    expect(phoneDetail?.snapshots_by_publication[pub.id]).toHaveLength(1);
    expect((await iphone.getTemplate('naval/v2'))?.content_md).toBe('# V2 Blueprint\n- 5s hook');
    expect((await iphone.listAssets({ operation: 'list_assets' }))).toHaveLength(1);

    // Offline concurrent conflicts:
    // 1) Both Mac and iPhone record metric snapshots for the same work without syncing first -> lossless union
    await mac.recordMetrics([{ publication_id: pub.id, views: 2500, likes: 90, source: 'agent_capture' }]);
    await iphone.recordMetrics([{ publication_id: pub.id, views: 3100, likes: 120, source: 'manual', note: '手机补录' }]);

    // 2) Both Mac and iPhone edit the same template Markdown offline -> newer wins + conflict copy preserved
    await mac.upsertTemplate({ id: 'naval/v2', content_md: '# V2 Mac Edit' });
    clock += 10_000;
    await iphone.upsertTemplate({ id: 'naval/v2', content_md: '# V2 iPhone Edit' });

    // 3) Mac adds Bilibili pub while iPhone updates work title offline -> both preserved!
    await mac.upsertPublication({ id: 'pub-bili-1', work_id: 'naval/ep01', platform: 'bilibili', status: 'published' });
    clock += 10_000;
    await iphone.upsertWork({ id: 'naval/ep01', title: '财富不等于金钱（精修标题）' });

    // Mac pushes first, then iPhone syncs (hits 409, pulls, merges, pushes), then Mac pulls merged state
    await converge(mac, vault, scope, now);
    await converge(iphone, vault, scope, now);
    await converge(mac, vault, scope, now);

    // Verify lossless metric union (all 3 snapshots exist on both devices!)
    const macSnaps = (await mac.getWork('naval/ep01'))?.snapshots_by_publication[pub.id] ?? [];
    const phoneSnaps = (await iphone.getWork('naval/ep01'))?.snapshots_by_publication[pub.id] ?? [];
    expect(macSnaps).toHaveLength(3);
    expect(phoneSnaps).toHaveLength(3);
    expect(macSnaps.map((s) => s.views)).toEqual([1200, 2500, 3100]);

    // Verify work merge kept iPhone title + Mac Bilibili publication + Mac local artifact
    const mergedMacWork = await mac.getWork('naval/ep01');
    expect(mergedMacWork?.work.title).toBe('财富不等于金钱（精修标题）');
    expect(mergedMacWork?.publications.map((p) => p.platform).sort()).toEqual(['bilibili', 'douyin']);
    expect(mergedMacWork?.work.artifacts[0]?.path).toBe('/Users/asong/Videos/ep01.mp4');

    // Verify template conflict preserved both bodies (canonical = newer iPhone edit + draft conflict copy of Mac edit)
    const allMacTemplates = await mac.listTemplates({ operation: 'list_templates' });
    expect(allMacTemplates).toHaveLength(2);
    expect(allMacTemplates.find((t) => t.id === 'naval/v2')?.content_md).toBe('# V2 iPhone Edit');
    expect(allMacTemplates.find((t) => t.id !== 'naval/v2')?.content_md).toBe('# V2 Mac Edit');

    // Delete asset on iPhone -> propagates to Mac
    await iphone.deleteAsset('asset-voice-1');
    await converge(iphone, vault, scope, now);
    await converge(mac, vault, scope, now);
    expect(await mac.listAssets({ operation: 'list_assets' })).toHaveLength(0);
    expect((await mac.getSyncStatus()).pending_count).toBe(0);
  });

  it('auto-seeds pre-existing local rows on first sync after scope switch and reconciles concurrent deletes', async () => {
    let clock = 1_700_100_000_000;
    const now = () => (clock += 1000);
    const mac = await makeStore('legacy-mac', now, 'MacBook Pro');
    const iphone = await makeStore('fresh-iphone', now, 'iPhone');

    // Simulate pre-existing Mac data written before connecting to a relay
    await mac.upsertWork({ id: 'legacy/ep01', kind: 'video', title: '存量老作品', stage: 'rendered' });
    await mac.resetSyncScope('https://relay-new.example|r2');
    // After resetSyncScope, creation_sync_files is empty until syncCreationVault runs seedUnsyncedLocalEntities
    expect((await mac.getSyncStatus()).pending_count).toBe(0);

    const vault = new MockCloudVault();
    await converge(mac, vault, 'https://relay-new.example|r2', now);
    expect(vault.snapshotPaths()).toEqual(['works/legacy~2fep01.json']);

    await converge(iphone, vault, 'https://relay-new.example|r2', now);
    expect((await iphone.getWork('legacy/ep01'))?.work.title).toBe('存量老作品');

    // Both devices delete the same work offline -> converges cleanly with 0 pending
    await mac.deleteWork('legacy/ep01');
    await iphone.deleteWork('legacy/ep01');
    await converge(mac, vault, 'https://relay-new.example|r2', now);
    await converge(iphone, vault, 'https://relay-new.example|r2', now);
    expect(await mac.getWork('legacy/ep01')).toBeNull();
    expect(await iphone.getWork('legacy/ep01')).toBeNull();
    expect((await iphone.getSyncStatus()).pending_count).toBe(0);
  });
});
