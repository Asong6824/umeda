import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { CreationStudioStore, type CreationSqlPort } from '@umeda/maker-shared/creation-store';
import { BlogPublisherCredentialStore, type SafeStoragePort } from '../blogCredentials';
import { exportBlogArchiveToDir } from '../blogExporter';
import { importLocalBlogRepo } from '../blogImporter';
import { importLocalStampsRepo } from '../stampImporter';
import { buildTosPutHeaders, uploadImageToTos } from '../tosUploader';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'umeda-blog-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeFakeSafeStorage(available = true): SafeStoragePort {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad ciphertext');
      return s.slice(4);
    },
  };
}

function makeNodeSqlitePort(): CreationSqlPort {
  const dbs = new Map<string, DatabaseSync>();
  const getDb = (dbPath: string) => {
    let db = dbs.get(dbPath);
    if (!db) {
      db = new DatabaseSync(dbPath);
      dbs.set(dbPath, db);
    }
    return db;
  };
  return {
    async open(dbPath) {
      getDb(dbPath);
      return { ok: true };
    },
    async exec(dbPath, sql, params = []) {
      const db = getDb(dbPath);
      const stmt = db.prepare(sql);
      if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) {
        return { ok: true, rows: stmt.all(...(params as Array<string | number | null>)) };
      }
      stmt.run(...(params as Array<string | number | null>));
      return { ok: true };
    },
    async batch(dbPath, statements) {
      const db = getDb(dbPath);
      db.exec('BEGIN');
      try {
        for (const s of statements) {
          db.prepare(s.sql).run(...((s.params ?? []) as Array<string | number | null>));
        }
        db.exec('COMMIT');
        return { ok: true };
      } catch (error) {
        db.exec('ROLLBACK');
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
    async migrate(dbPath, targetVersion, steps) {
      const db = getDb(dbPath);
      const current = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version ?? 0);
      for (const step of steps) {
        if (step.toVersion > current && step.toVersion <= targetVersion) {
          db.exec('BEGIN');
          try {
            for (const sql of step.sql) db.exec(sql);
            db.exec(`PRAGMA user_version = ${step.toVersion}`);
            db.exec('COMMIT');
          } catch (error) {
            db.exec('ROLLBACK');
            return { ok: false, message: error instanceof Error ? error.message : String(error) };
          }
        }
      }
      return { ok: true };
    },
  };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('Desktop blog studio main services', () => {
  it('encrypts blog & TOS secrets via safeStorage and refuses plaintext fallback', async () => {
    const dir = await makeTempDir();
    const cfgFile = path.join(dir, 'blog-config.json');

    const unavailable = new BlogPublisherCredentialStore(cfgFile, makeFakeSafeStorage(false));
    await expect(
      unavailable.updateConfig({ tos_access_key: 'fake-ak', tos_secret_key: 'fake-sk' }),
    ).rejects.toThrow(/密钥环/);

    const store = new BlogPublisherCredentialStore(cfgFile, makeFakeSafeStorage(true));
    const pub = await store.updateConfig({
      site_url: 'https://example.com/',
      tos_access_key: 'ak_test_123',
      tos_secret_key: 'sk_test_456',
      revalidate_secret: 'rev_secret_789',
    });

    expect(pub.site_url).toBe('https://example.com');
    expect(pub.tos_credentials_configured).toBe(true);
    expect(pub.revalidate_secret_configured).toBe(true);
    expect(JSON.stringify(pub)).not.toContain('ak_test_123');
    expect(JSON.stringify(pub)).not.toContain('sk_test_456');

    const onDisk = await fs.readFile(cfgFile, 'utf8');
    expect(onDisk).toContain('safe-storage:v1:');
    expect(onDisk).not.toContain('sk_test_456');

    const full = await store.readFull();
    expect(full.secrets.tos_access_key).toBe('ak_test_123');
    expect(full.secrets.revalidate_secret).toBe('rev_secret_789');
  });

  it('signs and uploads base64 PNG to Volcengine TOS via TOS4-HMAC-SHA256', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const signed = buildTosPutHeaders({
      config: {
        accessKeyId: 'ak_fake',
        secretAccessKey: 'sk_fake',
        endpoint: 'tos-cn-beijing.volces.com',
        region: 'cn-beijing',
        bucket: 'blog-assets-asong',
        publicBaseUrl: 'https://blog-assets-asong.tos-cn-beijing.volces.com',
      },
      objectKey: 'blog/tech/demo/abc.png',
      payload: pngBytes,
      contentType: 'image/png',
      now: new Date('2026-12-26T12:00:00.000Z'),
    });

    expect(signed.url).toBe('https://blog-assets-asong.tos-cn-beijing.volces.com/blog/tech/demo/abc.png');
    expect(signed.headers.authorization).toMatch(/^TOS4-HMAC-SHA256 Credential=ak_fake\/20261226\/cn-beijing\/tos\/request,/);
    expect(signed.headers['x-tos-acl']).toBe('public-read');

    let capturedUrl = '';
    const ref = await uploadImageToTos(
      {
        accessKeyId: 'ak_fake',
        secretAccessKey: 'sk_fake',
        endpoint: 'tos-cn-beijing.volces.com',
        region: 'cn-beijing',
        bucket: 'blog-assets-asong',
        publicBaseUrl: 'https://blog-assets-asong.tos-cn-beijing.volces.com',
      },
      {
        dataBase64: `data:image/png;base64,${pngBytes.toString('base64')}`,
        channel: 'tech',
        slug: 'tech/ai-engineering/demo',
        alt: '架构图',
      },
      async (url) => {
        capturedUrl = url;
        return new Response(null, { status: 200 });
      },
      1_700_000_000_000,
    );

    expect(capturedUrl).toMatch(/^https:\/\/blog-assets-asong\.tos-cn-beijing\.volces\.com\/blog\/tech\/demo\/[0-9a-f]{16}\.png$/);
    expect(ref.url).toBe(capturedUrl);
    expect(ref.alt).toBe('架构图');
    expect(ref.size_bytes).toBe(pngBytes.byteLength);
  });

  it('imports existing personalsite mdx posts and content-graph read-only', async () => {
    const dir = await makeTempDir();
    const repoDir = path.join(dir, 'repo');
    await fs.mkdir(path.join(repoDir, 'content', 'blog', 'tech', 'ai-engineering'), { recursive: true });
    await fs.mkdir(path.join(repoDir, 'src', 'data'), { recursive: true });

    const mdxPath = path.join(repoDir, 'content', 'blog', 'tech', 'ai-engineering', 'demo.mdx');
    const mdxContent = [
      '---',
      'title: "示例文章"',
      'date: "2026-12-20"',
      'author: "阿松"',
      'tags:',
      '  - "Agent"',
      'channel: "tech"',
      'column: "ai-engineering"',
      'excerpt: "这是一篇示例"',
      'pinned: false',
      '---',
      '',
      '## 小节',
      '',
      '正文内容',
    ].join('\n');
    await fs.writeFile(mdxPath, mdxContent, 'utf8');

    await fs.writeFile(
      path.join(repoDir, 'src', 'data', 'content-graph.ts'),
      `export const CONTENT_GRAPH_TRAILS = [
        { id: 'agent', name: 'Agent 工程', label: '概念', description: '参见 https://example.com/a', articles: ['tech/ai-engineering/demo'] },
      ];
      export const CONTENT_GRAPH_RELATIONS = [];`,
      'utf8',
    );

    const store = new CreationStudioStore({
      databasePath: path.join(dir, 'creation.sqlite'),
      sql: makeNodeSqlitePort(),
    });

    const result = await importLocalBlogRepo(store, repoDir, { siteUrl: 'https://blog.example.com' });
    expect(result.imported_count).toBe(1);
    expect(result.imported_trails).toBe(1);

    const bundle = await store.getArticleBundle('blog/tech/ai-engineering/demo');
    expect(bundle?.frontmatter.title).toBe('示例文章');
    expect(bundle?.content_md).toContain('## 小节');
    expect(bundle?.publish_enabled).toBe(true);

    const graph = await store.getBlogGraph();
    expect(graph.trails).toHaveLength(1);
    expect(graph.trails[0].description).toBe('参见 https://example.com/a');
    expect(graph.trails[0].articles).toEqual(['tech/ai-engineering/demo']);

    // Original file untouched
    expect(await fs.readFile(mdxPath, 'utf8')).toBe(mdxContent);

    // Export archive back to a clean directory (including embeds & content-graph.json)
    await store.upsertArticleBundle({
      work_id: 'blog/tech/ai-engineering/demo',
      embeds: [
        {
          id: 'w1',
          kind: 'widget',
          title: 'Demo Widget',
          bundle_html: '<p>hi</p>',
          version: 1,
          updated_at: 1_700_000_000_000,
        },
      ],
    });
    const exportDir = path.join(dir, 'exported');
    const exported = await exportBlogArchiveToDir(store, exportDir);
    expect(exported.exported_count).toBe(1);
    const exportedMdx = await fs.readFile(
      path.join(exportDir, 'content', 'blog', 'tech', 'ai-engineering', 'demo.mdx'),
      'utf8',
    );
    expect(exportedMdx).toContain('title: "示例文章"');
    expect(exportedMdx).toContain('## 小节');
    const exportedGraph = JSON.parse(await fs.readFile(exported.exported_graph_path, 'utf8'));
    expect(exportedGraph.trails).toHaveLength(1);
    const exportedEmbeds = JSON.parse(
      await fs.readFile(path.join(exportDir, 'content', 'embeds', 'tech', 'ai-engineering', 'demo.json'), 'utf8'),
    );
    expect(exportedEmbeds[0].id).toBe('w1');
  });

  it('imports personalsite stamps.ts read-only with placeholder date detection and routes', async () => {
    const dir = await makeTempDir();
    const repoDir = path.join(dir, 'repo');
    await fs.mkdir(path.join(repoDir, 'src', 'data'), { recursive: true });
    const stampsTs = `
      export const stations = [
        { id: 'ibaraki', name: '茨木駅', line: 'JR京都線', city: '茨木', prefecture: '大阪府', region: '近畿', operator: 'JR西日本', lat: 34.8154, lng: 135.5623 },
        { id: 'ogaki', name: '大垣駅', line: '東海道本線', city: '大垣', prefecture: '岐阜県', region: '東海', operator: 'JR東海', lat: 35.3703, lng: 136.6069 },
      ];
      export const stampRecords = [
        { id: '090', stationId: 'ibaraki', date: '2025/05/25', images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrw-ibaraki.jpg' }, story: '茨木站是我使用最频繁的车站', size: 'square' },
        // TODO: 请替换以下占位日期和图片 URL
        { id: '094', stationId: 'ogaki', date: '2026/05/25', collectedAt: '改札外 観光案内所（JR東海实体印章已撤去）', images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrc-r150-oogaki.jpg' }, size: 'square' },
      ];
      export const stationRoutes = [
        { fromStationId: 'ibaraki', toStationId: 'ogaki', line: '東海道本線', duration: '約1時間20分' },
      ];
    `;
    await fs.writeFile(path.join(repoDir, 'src', 'data', 'stamps.ts'), stampsTs, 'utf8');

    const store = new CreationStudioStore({
      databasePath: path.join(dir, 'creation.sqlite'),
      sql: makeNodeSqlitePort(),
    });
    const res = await importLocalStampsRepo(store, repoDir);
    expect(res.imported_stations).toBe(2);
    expect(res.imported_stamps).toBe(2);
    expect(res.imported_routes).toBe(1);

    const state = await store.listStampsState();
    expect(state.stations.find((s) => s.id === 'ogaki')?.stamp_status).toBe('removed');
    expect(state.stamps.find((s) => s.id === '094')?.date_placeholder).toBe(true);
    expect(state.stamps.find((s) => s.id === '090')?.relation_roles).toEqual(['生活主场', '通学必经']);
    expect(state.routes).toHaveLength(1);
  });
});
