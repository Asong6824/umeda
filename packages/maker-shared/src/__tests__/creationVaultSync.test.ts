/**
 * 测试价值
 * - 生产入口与可观察结果：CreationStudioStore + syncCreationVault 跨端同步契约：
 *   1. Bijective Vault 路径编码（支持含 `/`、`~`、中文、点号的 ID 且满足 Vault 路径安全规则）；
 *   2. Markdown + YAML frontmatter 模板与 JSON 作品/指标/资产往返序列化；
 *   3. 双端离线写入与 409 冲突合并：指标快照按 id 无损并集、作品与分发合并保留 Mac 实体路径、
 *      模板正文冲突自动保留 Conflict Copy 不静默丢文稿；
 *   4. 存量本地记录首次接入同步自动 seed 上传、删除跨端传播及删除模板后作品解绑同步；
 *   5. 旧版客户端升级新增同步实体类型后自动回拨 cursor 补拉（零带宽跳过已有文件、不误产生模板冲突副本、
 *      不复活本地待删记录，且后续同步不再重复回拨；降级时只收窄能力签名不盲目全量回扫）；
 *   6. 批量拉取与推送按受控并发度（≤ 6）执行，乱序推送回执下 cursor 仍按连续区间准确推进、遇并发写入缺口停在缺口前；
 *   7. 从云端公开快照恢复车站印章与博客文章（缺失补齐不覆盖本地编辑、显式覆盖生效、写入后自动标脏同步进 CloudVault 供全端拉取）。
 * - 规则依据：docs/dev-rules/umeda-client-architecture.md、docs/dev-rules/server-channel-review.md。
 * - 现有覆盖缺口：此前仅测试同版本双端同步，未覆盖旧版已推进 cursor 跳过新实体类型后再升级的回补路径。
 * - 最小失败输入：旧版已同步 legacy work/template 并将 cursor 推进越过远端 article/blog_graph/station/stamp
 *   （同时存在未推送的本地模板编辑与本地作品删除），升级新版后直接同步。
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
import {
  importCloudBlogRelease,
  importCloudStampsRelease,
  type CloudRestoreFetch,
} from '../creationCloudRestore';

/** Minimal in-memory CloudVault server with exact CAS (`baseRevision`) semantics. */
class MockCloudVault implements CreationVaultTransport {
  readonly vaults = new Map<string, string>();
  readonly changesCalls: number[] = [];
  readonly readPaths: string[] = [];
  private revision = 0;
  private readonly files = new Map<string, { meta: CreationVaultFileMeta; bytes: Uint8Array }>();
  private readonly history = new Map<string, Uint8Array>();

  async register(info: { id: string; name: string }): Promise<void> {
    this.vaults.set(info.id, info.name);
  }

  async changes(_id: string, after = 0) {
    this.changesCalls.push(after);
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
    this.readPaths.push(file.path);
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

  it('backfills newly supported entity kinds after upgrade without re-reading synced files or corrupting pending local edits', async () => {
    let clock = 1_700_200_000_000;
    const now = () => (clock += 1000);
    const scope = 'https://umeda.example|relay-upgrade';
    const vault = new MockCloudVault();
    const sender = await makeStore('sender-new', now, 'Mac Studio');
    const upgraded = await makeStore('upgraded-mac', now, 'MacBook Pro');

    // Step 1: Sender writes legacy entities (works + template) and syncs them to both devices.
    await sender.upsertTemplate({
      id: 'naval/v1',
      kind: 'video',
      version: 'V1',
      title: '基础模板',
      content_md: '# V1 body',
    });
    await sender.upsertWork({ id: 'legacy/keep', kind: 'video', title: '保留作品', stage: 'published' });
    await sender.upsertWork({ id: 'legacy/delete-me', kind: 'video', title: '本地将删除的作品', stage: 'drafting' });
    await converge(sender, vault, scope, now);
    await converge(upgraded, vault, scope, now);

    // Step 2: Sender (on newer schema) uploads Personal Site entities (blog article, graph, station, stamp).
    await sender.upsertWork({
      id: 'blog/tech/ai/hello',
      kind: 'article',
      series_id: 'blog-tech',
      title: 'Hello Blog',
      stage: 'published',
    });
    await sender.upsertArticleBundle({
      work_id: 'blog/tech/ai/hello',
      blog_slug: 'tech/ai/hello',
      frontmatter: {
        title: 'Hello Blog',
        date: '2026-12-28',
        author: '阿松',
        tags: ['ai'],
        excerpt: 'summary',
        coverImage: '',
        pinned: false,
        hidden: false,
        channel: 'tech',
        column: 'ai',
      },
      content_md: '# Hello from remote vault',
      publish_enabled: true,
    });
    await sender.updateBlogGraph({
      trails: [{ id: 'trail-1', name: 'AI Trail', label: 'AI', description: '', articles: ['tech/ai/hello'] }],
      relations: [],
    });
    await sender.upsertStation({
      id: 'kyoto',
      name: '京都駅',
      line: 'JR 東海道本線',
      city: '京都市',
      prefecture: '京都府',
      region: '近畿',
    });
    await sender.upsertStamp({
      id: 'stamp-kyoto-1',
      station_id: 'kyoto',
      date: '2026/12/20',
      images: { stamp: 'https://cdn.example/kyoto.png' },
      story: 'First stamp',
    });
    await converge(sender, vault, scope, now);

    const latestCursor = (await sender.getSyncStatus()).cursor;
    expect(latestCursor).toBeGreaterThan(4);

    // Step 3: Simulate `upgraded` having previously run an older client that advanced cursor to latestCursor
    // while ignoring unknown Personal Site paths, AND having offline dirty local edits/deletes on legacy files.
    await upgraded.setSyncMeta('cursor', String(latestCursor));
    await upgraded.setSyncMeta('supported_entity_kinds', '');
    await upgraded.upsertTemplate({ id: 'naval/v1', content_md: '# V1 locally edited offline' });
    await upgraded.deleteWork('legacy/delete-me');

    vault.changesCalls.length = 0;
    vault.readPaths.length = 0;

    // Step 4: Upgraded client syncs. Must rewind cursor to 0 once, pull missed Personal Site entities,
    // skip already-synced legacy files without re-reading them, and preserve local dirty edit & delete.
    await converge(upgraded, vault, scope, now);

    expect(vault.changesCalls[0]).toBe(0);
    expect(vault.readPaths).not.toContain('works/legacy~2fkeep.json');
    expect(vault.readPaths).not.toContain('works/legacy~2fdelete-me.json');
    expect(vault.readPaths).not.toContain('templates/naval~2fv1.md');

    const pulledArticles = await upgraded.listArticleBundles(true);
    expect(pulledArticles).toHaveLength(1);
    expect(pulledArticles[0]?.content_md).toBe('# Hello from remote vault');
    expect((await upgraded.getBlogGraph()).trails).toHaveLength(1);
    expect((await upgraded.listStampsState()).stations).toHaveLength(1);
    expect((await upgraded.listStampsState()).stamps).toHaveLength(1);

    // Local dirty template edit must NOT create a spurious Conflict Copy, and local delete must NOT resurrect.
    const templates = await upgraded.listTemplates({ operation: 'list_templates' });
    expect(templates).toHaveLength(1);
    expect(templates[0]?.content_md).toBe('# V1 locally edited offline');
    expect(await upgraded.getWork('legacy/delete-me')).toBeNull();
    expect((await upgraded.getSyncStatus()).pending_count).toBe(0);

    // Step 5: Next steady-state sync must NOT rewind cursor to 0 again.
    const cursorAfterCatchup = (await upgraded.getSyncStatus()).cursor;
    vault.changesCalls.length = 0;
    await syncCreationVault({ scope, store: upgraded, vault, current: () => true, now });
    expect(vault.changesCalls).toEqual([cursorAfterCatchup]);

    // Step 6: Simulated downgrade (saved signature is a superset containing an unknown future kind)
    // must NOT trigger a pointless rewind to 0, but narrows stored signature so future re-upgrade backfills.
    await upgraded.setSyncMeta('supported_entity_kinds', `${await upgraded.getSyncMeta('supported_entity_kinds')},future_podcast`);
    vault.changesCalls.length = 0;
    await syncCreationVault({ scope, store: upgraded, vault, current: () => true, now });
    expect(vault.changesCalls).toEqual([cursorAfterCatchup]);
    expect(await upgraded.getSyncMeta('supported_entity_kinds')).not.toContain('future_podcast');
  });

  it('bounds concurrent reads/writes and advances cursor contiguously across out-of-order push receipts', async () => {
    let clock = 1_700_300_000_000;
    const now = () => (clock += 1000);
    const scope = 'https://umeda.example|relay-concurrent';
    const baseVault = new MockCloudVault();
    const writer = await makeStore('writer-batch', now, 'Mac');
    const reader = await makeStore('reader-batch', now, 'iPhone');

    for (let i = 1; i <= 12; i += 1) {
      await writer.upsertStation({
        id: `st-${String(i).padStart(2, '0')}`,
        name: `Station ${i}`,
        line: 'Line',
        city: 'Kyoto',
        prefecture: 'Kyoto',
        region: '近畿',
      });
    }

    let activeWrites = 0;
    let maxActiveWrites = 0;
    let activeReads = 0;
    let maxActiveReads = 0;
    let writeCount = 0;

    // Wrap vault with deterministic microtask interleaving (no real timers) that finishes later
    // writes before earlier ones to verify contiguous cursor advance under out-of-order receipts.
    const deferred: Array<() => void> = [];
    const flushDeferredReverse = () => {
      while (deferred.length > 0) deferred.pop()!();
    };
    const concurrentVault: CreationVaultTransport = {
      register: (info) => baseVault.register(info),
      changes: (id, after) => baseVault.changes(id, after),
      async read(id, file) {
        activeReads += 1;
        maxActiveReads = Math.max(maxActiveReads, activeReads);
        try {
          await Promise.resolve();
          return await baseVault.read(id, file);
        } finally {
          activeReads -= 1;
        }
      },
      async write(id, path, bytes, baseRev) {
        activeWrites += 1;
        maxActiveWrites = Math.max(maxActiveWrites, activeWrites);
        writeCount += 1;
        const seq = writeCount;
        try {
          const meta = await baseVault.write(id, path, bytes, baseRev);
          // Delay first 3 receipts and resolve them in reverse order once the 4th write finishes.
          if (seq <= 3) {
            await new Promise<void>((resolve) => {
              deferred.push(resolve);
            });
          } else if (seq === 4) {
            flushDeferredReverse();
          }
          return meta;
        } finally {
          activeWrites -= 1;
        }
      },
      remove: (id, path, baseRev) => baseVault.remove(id, path, baseRev),
    };

    await syncCreationVault({ scope, store: writer, vault: concurrentVault, current: () => true, now });
    expect(maxActiveWrites).toBeGreaterThan(1);
    expect(maxActiveWrites).toBeLessThanOrEqual(6);
    // All 12 contiguous writes (revs 1..12) must advance cursor cleanly to 12 despite out-of-order completion.
    expect((await writer.getSyncStatus()).cursor).toBe(12);
    expect((await writer.getSyncStatus()).pending_count).toBe(0);

    // Reader pulls all 12 stations concurrently with bounded reads.
    await syncCreationVault({ scope, store: reader, vault: concurrentVault, current: () => true, now });
    expect(maxActiveReads).toBeGreaterThan(1);
    expect(maxActiveReads).toBeLessThanOrEqual(6);
    expect((await reader.listStampsState()).stations).toHaveLength(12);
    expect((await reader.getSyncStatus()).cursor).toBe(12);
  });

  it('restores stations/stamps and blog articles from published cloud snapshots and feeds CloudVault for cross-device sync', async () => {
    let clock = 1_700_400_000_000;
    const now = () => (clock += 1000);
    const scope = 'https://umeda.example|relay-restore';
    const vault = new MockCloudVault();
    const mac = await makeStore('mac-restore', now, 'MacBook Pro');
    const iphone = await makeStore('iphone-restore', now, 'iPhone');

    const mockFetch: CloudRestoreFetch = async (url) => {
      if (url === 'https://umeda.example/api/stamps/public/current') {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            schemaVersion: 1,
            rev: 'stamps-20261227-init',
            publishedAt: 1_700_399_000_000,
            stations: [
              { id: 'kyoto', name: '京都駅', line: 'JR東海道本線', city: '京都市', prefecture: '京都府', region: '近畿', lat: 34.9858, lng: 135.7588 },
              { id: 'osaka', name: '大阪駅', line: 'JR東海道本線', city: '大阪市', prefecture: '大阪府', region: '近畿' },
            ],
            stampRecords: [
              { id: '001', stationId: 'kyoto', date: '2025/02/06', images: { stamp: 'https://cdn.example/kyoto.jpg' }, story: 'Cloud Kyoto story', size: 'square', relationRoles: ['旅途偶遇'] },
              { id: '002', stationId: 'osaka', date: '2026/05/25', images: { stamp: 'https://cdn.example/osaka.jpg' }, size: 'square' },
              { id: '003', stationId: 'osaka', date: '2026/05/25', images: { stamp: 'https://cdn.example/osaka2.jpg' }, size: 'square' },
              { id: '004', stationId: 'osaka', date: '2026/05/25', images: { stamp: 'https://cdn.example/osaka3.jpg' }, size: 'square' },
            ],
            stationRoutes: [
              { fromStationId: 'kyoto', toStationId: 'osaka', routeType: 'railway', line: 'JR京都線', duration: '29min' },
            ],
            journeys: [
              { id: 'j-kansai', title: '关西初行', dateRange: '2025/02', description: 'Kansai loop', stationIds: ['kyoto', 'osaka'], linkedPostSlugs: ['life/japan/kyoto'] },
            ],
          }),
        };
      }
      if (url === 'https://umeda.example/api/blog/public/current') {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            version: 2,
            rev: 'rev-20261226-init',
            publishedAt: '2026-12-26T14:41:50.000Z',
            items: [
              {
                slug: 'life/japan/kyoto',
                rel: 'life/japan/kyoto.mdx',
                data: { title: '京都札记', date: '2026-12-20', author: '阿松', tags: ['日本'], excerpt: '漫步鸭川', coverImage: '', pinned: false, hidden: false, channel: 'life', column: 'japan' },
                components: [],
              },
            ],
            graph: {
              trails: [{ id: 'trail-jp', name: '日本铁道', label: 'JP', description: '', articles: ['life/japan/kyoto'] }],
              relations: [],
            },
          }),
        };
      }
      if (url.startsWith('https://umeda.example/api/blog/public/post?slug=life%2Fjapan%2Fkyoto')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            rev: 'rev-20261226-init',
            slug: 'life/japan/kyoto',
            frontmatter: { title: '京都札记', date: '2026-12-20', author: '阿松', tags: ['日本'], excerpt: '漫步鸭川', coverImage: '', pinned: false, hidden: false, channel: 'life', column: 'japan' },
            content: '# 京都札记\n\n鸭川的风。',
            components: [],
            embeds: [],
          }),
        };
      }
      return { ok: false, status: 404, text: async () => 'not found', json: async () => ({ error: 'NOT_FOUND' }) };
    };

    // Pre-create a local edit for stamp 001 so additive restore skips it without clobbering.
    await mac.upsertStation({ id: 'kyoto', name: '京都駅（本地自定义）', line: 'JR', city: '京都', prefecture: '京都府', region: '近畿' });
    await mac.upsertStamp({ id: '001', station_id: 'kyoto', date: '2025/02/06', images: { stamp: 'https://cdn.example/kyoto.jpg' }, story: 'My local unsynced story' });

    const stampsAdditive = await importCloudStampsRelease(mac, {
      relayBaseUrl: 'https://umeda.example',
      fetcher: mockFetch,
      overwriteExisting: false,
    });
    expect(stampsAdditive).toMatchObject({
      published_rev: 'stamps-20261227-init',
      imported_stations: 1,
      imported_stamps: 3,
      imported_routes: 1,
      imported_journeys: 1,
      skipped_count: 2,
    });
    expect((await mac.getStamp('001'))?.story).toBe('My local unsynced story');
    expect((await mac.getStamp('002'))?.date_placeholder).toBe(true);

    // Explicit overwrite replaces local stamp 001 with cloud snapshot text.
    await importCloudStampsRelease(mac, {
      relayBaseUrl: 'https://umeda.example',
      fetcher: mockFetch,
      overwriteExisting: true,
    });
    expect((await mac.getStamp('001'))?.story).toBe('Cloud Kyoto story');

    // Restore blog release as well.
    const blogRes = await importCloudBlogRelease(mac, {
      relayBaseUrl: 'https://umeda.example',
      fetcher: mockFetch,
    });
    expect(blogRes).toMatchObject({
      published_rev: 'rev-20261226-init',
      imported_count: 1,
      skipped_count: 0,
      imported_trails: 1,
    });

    // Restored records must sync cleanly through CloudVault to iPhone.
    await converge(mac, vault, scope, now);
    await converge(iphone, vault, scope, now);
    const phoneStamps = await iphone.listStampsState();
    expect(phoneStamps.stations).toHaveLength(2);
    expect(phoneStamps.stamps).toHaveLength(4);
    expect(phoneStamps.routes).toHaveLength(1);
    expect(phoneStamps.journeys).toHaveLength(1);
    expect((await iphone.listArticleBundles(true))[0]?.content_md).toContain('鸭川的风');
    expect((await iphone.getBlogGraph()).trails).toHaveLength(1);
  });
});
