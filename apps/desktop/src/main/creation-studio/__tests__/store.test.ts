/**
 * 测试价值
 * - 生产入口与可观察结果：CreationStudioStore.execute（真实 SQLite + 实体文件绑定模型）：
 *   录入视频/写作作品时同步绑定实体文件路径（自动补齐体积与本机存在性）、跨设备缺失文件优雅降级（exists=false）、
 *   仅允许预览已绑定图片产物（不接受未绑定任意路径）、可复用内容资产 CRUD、多平台 1:N 分发与 24h/7d 指标窗口对比、
 *   版本化 Markdown 创作模板 CRUD 与播放数据关联（含 V1→V2 重制标记、删除安全解绑与模板聚合复盘计算），
 *   以及已有 v1 数据库自动迁移到 v4 并在读取时平滑转换旧 `source_json`。
 * - 规则依据：docs/dev-rules/electron-security-and-process-boundaries.md（仅按持久绑定 ID 读盘，不开放任意路径）、
 *   docs/dev-rules/umeda-client-architecture.md（逻辑身份独立于设备与目录）。
 * - 现有覆盖缺口：去除目录扫描器并升至 schema v2 后，需保护实体文件绑定、跨设备缺失文件降级、内容资产持久化与 v1→v2 迁移契约。
 * - 最小失败输入：绑定另一台设备不存在的路径时保存失败或崩溃；尝试打开未绑定/不存在的文件；在已有 v1 库上升级 v2 失败或丢数据。
 * - tier：unit（进程内真实 better-sqlite3 + os.tmpdir 临时文件，不访问用户真实目录）。
 * - 实测耗时：82 ms（4 cases，macOS 本机）。
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aggregateComparisonRowsByWork,
  computeTemplateAggregates,
  formatTemplateVersionPair,
  resolveWindowSnapshot,
  suggestNextTemplateVersion,
} from '@umeda/maker-shared/creation-studio';
import { createLibraryDbCore, type SqliteDatabaseConstructor } from '../../umeda-brain/libraryDbCore';
import { LibrarySqlService } from '../../umeda-brain/librarySqlService';
import { CreationStudioStore } from '../store';

describe('CreationStudioStore (entity file bindings & portable assets)', () => {
  let tmp: string;
  let videoFile: string;
  let coverFile: string;
  let essayFile: string;
  let sql: LibrarySqlService;
  let store: CreationStudioStore;
  let clock: number;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'creation-studio-'));
    videoFile = path.join(tmp, 'ep01.mp4');
    coverFile = path.join(tmp, 'ep01-cover-3x4.png');
    essayFile = path.join(tmp, 'essay-01.md');
    fs.writeFileSync(videoFile, Buffer.alloc(2048));
    fs.writeFileSync(coverFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(essayFile, '# Essay\n', 'utf8');
    clock = Date.UTC(2026, 11, 20, 4, 0, 0);

    sql = new LibrarySqlService({
      workerScriptPath: () => path.join(tmp, 'unused.js'),
      betterSqliteModulePath: () => 'better-sqlite3',
      createCore: (ctor) => createLibraryDbCore({ DatabaseCtor: ctor }),
      inProcessCtor: Database as unknown as SqliteDatabaseConstructor,
    });

    store = new CreationStudioStore({
      databasePath: path.join(tmp, 'creation.sqlite'),
      sql,
      now: () => clock,
      deviceHint: () => 'macbook-pro',
    });
  });

  afterEach(async () => {
    await sql.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('records works with local entity file bindings, enriches stats, and degrades gracefully for remote-device files', async () => {
    const missingRemotePath = path.join(tmp, 'only-on-other-mac.mp4');
    const created = await store.execute({
      operation: 'upsert_work',
      work: {
        id: 'naval/ep01',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        slug: 'ep01',
        title: '财富不等于金钱',
        stage: 'rendered',
        production_meta: { duration_sec: 419, voice: 'Sulafat', bgm: 'lyria-4' },
        work_project_id: 'proj-naval',
        work_task_id: 'task-ep01',
        knowledge_links: [{ vault_id: 'v1', path: 'review/ep01.md', title: 'EP01 复盘' }],
        artifacts: [
          { id: 'art-video', role: 'video', label: '成片 MP4', path: videoFile },
          { id: 'art-cover', role: 'cover', label: '3:4 封面', path: coverFile, variant: '3x4' },
          { id: 'art-remote', role: 'video', label: '另一台电脑的高清版', path: missingRemotePath, device_hint: 'studio-mac' },
        ],
      },
    });
    expect(created.ok).toBe(true);
    expect(created.work?.artifacts).toHaveLength(3);

    const detail = await store.execute({ operation: 'get_work', id: 'naval/ep01' });
    const arts = detail.detail?.work.artifacts ?? [];
    expect(arts.find((a) => a.id === 'art-video')).toMatchObject({ exists: true, size_bytes: 2048, device_hint: 'macbook-pro' });
    expect(arts.find((a) => a.id === 'art-remote')).toMatchObject({ exists: false, device_hint: 'studio-mac' });

    // Bound image cover can be previewed; non-image video or unknown artifact ID returns null
    const coverPreview = await store.execute({ operation: 'read_artifact_preview', work_id: 'naval/ep01', artifact_id: 'art-cover' });
    expect(coverPreview.preview_data_url).toMatch(/^data:image\/png;base64,/);

    const videoPreview = await store.execute({ operation: 'read_artifact_preview', work_id: 'naval/ep01', artifact_id: 'art-video' });
    expect(videoPreview.preview_data_url).toBeNull();

    const unknownPreview = await store.execute({ operation: 'read_artifact_preview', work_id: 'naval/ep01', artifact_id: 'nonexistent' });
    expect(unknownPreview.preview_data_url).toBeNull();

    // Article work with bound markdown file coexists cleanly
    const article = await store.execute({
      operation: 'upsert_work',
      work: {
        kind: 'article',
        title: '关于 AI 创作工作流',
        stage: 'drafting',
        artifacts: [{ role: 'document', path: essayFile }],
      },
    });
    expect(article.ok).toBe(true);
    const list = await store.execute({ operation: 'list_works' });
    expect(list.stats).toMatchObject({ total_works: 2, video_works: 1, article_works: 1 });
  });

  it('manages reusable portable assets and multi-platform time-series metric snapshots', async () => {
    await store.execute({
      operation: 'upsert_work',
      work: { id: 'naval/ep01', kind: 'video', title: '财富不等于金钱', stage: 'rendered' },
    });

    const asset = await store.execute({
      operation: 'upsert_asset',
      asset: {
        kind: 'voice',
        title: 'Sulafat 旁白音色',
        description: 'Gemini 3.8 Flash TTS 整章模式',
        tags: ['tts', 'naval'],
        local_path: essayFile,
        cloud_ref: {
          provider: 'google_drive',
          remote_path: 'creation/assets/voice/sulafat.md',
          object_id: 'gd_asset_1',
          web_url: 'https://drive.google.com/file/d/gd_asset_1/view',
        },
      },
    });
    expect(asset.ok).toBe(true);
    const assetList = await store.execute({ operation: 'list_assets', kind: 'voice' });
    expect(assetList.assets?.[0]).toMatchObject({
      title: 'Sulafat 旁白音色',
      local_exists: true,
      cloud_ref: { provider: 'google_drive', object_id: 'gd_asset_1' },
    });

    const publishTime = clock - 72 * 3_600_000;
    const douyin = await store.execute({
      operation: 'upsert_publication',
      publication: {
        work_id: 'naval/ep01',
        platform: 'douyin',
        status: 'published',
        platform_title: '纳瓦尔：为什么努力打工很难变富？',
        cover_variant: '3x4',
        platform_item_id: 'aweme_9988',
        published_at: publishTime,
      },
    });
    const douyinId = douyin.publication!.id;

    await store.execute({
      operation: 'upsert_publication',
      publication: {
        work_id: 'naval/ep01',
        platform: 'bilibili',
        status: 'published',
        platform_title: '【纳瓦尔宝典01】财富不等于金钱',
        platform_item_id: 'BV1xx411c7mD',
        published_at: publishTime,
      },
    });

    const rec = await store.execute({
      operation: 'record_metrics',
      entries: [
        { publication_id: douyinId, captured_at: publishTime + 24 * 3_600_000, views: 12000, completion_rate: 31.5, source: 'agent_capture' },
        { platform: 'douyin', platform_item_id: 'aweme_9988', captured_at: publishTime + 72 * 3_600_000, views: 35000, completion_rate: 28.4, source: 'agent_capture' },
        { work_id: 'naval/ep01', platform: 'bilibili', captured_at: publishTime + 24 * 3_600_000, views: 4200, completion_rate: 44.0, source: 'agent_capture' },
        { platform: 'xiaohongshu', platform_item_id: 'missing', views: 10 },
      ],
    });
    expect(rec.recorded).toHaveLength(3);
    expect(rec.skipped).toHaveLength(1);

    const win24 = await store.execute({ operation: 'query_metrics', mode: 'window', target_hours: 24 });
    expect(win24.comparisons?.find((c) => c.platform === 'douyin')).toMatchObject({
      window_match: 'exact',
      snapshot: { views: 12000 },
    });

    // Write coalescing: re-scraping identical metrics updates verified_at in place without duplicate rows
    const dupCheckTime = publishTime + 74 * 3_600_000;
    const dupRec = await store.execute({
      operation: 'record_metrics',
      entries: [
        { publication_id: douyinId, captured_at: dupCheckTime, views: 35000, completion_rate: 28.4, source: 'agent_capture' },
      ],
    });
    expect(dupRec.recorded?.[0]?.verified_at).toBe(dupCheckTime);

    // list_works attaches only the latest snapshot + total count per publication via SQL window query
    const listed = await store.execute({ operation: 'list_works' });
    const pubs = listed.works?.find((w) => w.id === 'naval/ep01')?.publications ?? [];
    expect(pubs.find((p) => p.platform === 'douyin')).toMatchObject({
      snapshot_count: 2,
      latest_metrics: { views: 35000, completion_rate: 28.4, verified_at: dupCheckTime },
    });
    expect(pubs.find((p) => p.platform === 'bilibili')).toMatchObject({
      snapshot_count: 1,
      latest_metrics: { views: 4200, completion_rate: 44.0 },
    });

    // Honest window alignment: 72h is exact on douyin (72h), uncovered on bilibili (only 24h)
    const win72 = await store.execute({ operation: 'query_metrics', mode: 'window', target_hours: 72 });
    expect(win72.comparisons?.find((c) => c.platform === 'douyin')?.window_match).toBe('exact');
    expect(win72.comparisons?.find((c) => c.platform === 'bilibili')?.window_match).toBe('uncovered');

    // Bracketed linear interpolation when irregular captures straddle target hours (10h + 40h -> 24h)
    const interp = resolveWindowSnapshot(
      [
        {
          id: 's1', publication_id: 'p1', captured_at: 10 * 3_600_000, hours_since_publish: 10,
          views: 100, likes: 10, comments: 0, favorites: 0, shares: 0, new_followers: 0,
          completion_rate: 20, avg_watch_sec: 10, ctr: null, platform_extra: {}, source: 'agent_capture', note: '',
        },
        {
          id: 's2', publication_id: 'p1', captured_at: 40 * 3_600_000, hours_since_publish: 40,
          views: 400, likes: 40, comments: 0, favorites: 0, shares: 0, new_followers: 0,
          completion_rate: 50, avg_watch_sec: 25, ctr: null, platform_extra: {}, source: 'agent_capture', note: '',
        },
      ],
      24,
    );
    expect(interp.match).toBe('interpolated');
    expect(interp.anchorHours).toEqual([10, 40]);
    expect(interp.snapshot.views).toBe(240);

    // Correcting published_at recomputes hours_since_publish on existing snapshots
    await store.execute({
      operation: 'upsert_publication',
      publication: { id: douyinId, work_id: 'naval/ep01', platform: 'douyin', published_at: publishTime + 2 * 3_600_000 },
    });
    const timeline = await store.execute({ operation: 'query_metrics', mode: 'timeline', publication_id: douyinId });
    expect(timeline.snapshots?.map((s) => s.hours_since_publish)).toEqual([22, 70]);
  });

  it('migrates an existing v1 database cleanly to v2 and converts legacy source_json on read', async () => {
    const legacyDbPath = path.join(tmp, 'legacy-v1.sqlite');
    const raw = new Database(legacyDbPath);
    raw.exec(`
      CREATE TABLE creation_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE creation_works (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        series_id TEXT,
        series_title TEXT,
        slug TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        stage TEXT NOT NULL DEFAULT 'planned',
        source_json TEXT NOT NULL DEFAULT '{}',
        work_project_id TEXT,
        work_task_id TEXT,
        knowledge_links_json TEXT NOT NULL DEFAULT '[]',
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived_at INTEGER
      );
      CREATE TABLE creation_publications (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned',
        platform_title TEXT NOT NULL DEFAULT '',
        caption TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '[]',
        cover_variant TEXT,
        collection_name TEXT,
        platform_item_id TEXT,
        platform_url TEXT,
        account_name TEXT,
        published_at INTEGER,
        notes TEXT NOT NULL DEFAULT '',
        extra_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE creation_metric_snapshots (
        id TEXT PRIMARY KEY,
        publication_id TEXT NOT NULL,
        captured_at INTEGER NOT NULL,
        hours_since_publish REAL,
        views INTEGER,
        likes INTEGER,
        comments INTEGER,
        favorites INTEGER,
        shares INTEGER,
        new_followers INTEGER,
        completion_rate REAL,
        avg_watch_sec REAL,
        ctr REAL,
        platform_extra_json TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT 'manual',
        note TEXT NOT NULL DEFAULT ''
      );
      PRAGMA user_version = 1;
    `);
    raw.prepare(`
      INSERT INTO creation_works (id, kind, title, summary, stage, source_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'naval/ep01',
      'video',
      '旧版扫描作品',
      '',
      'rendered',
      JSON.stringify({
        kind: 'local_video_factory',
        root_path: tmp,
        video_rel_path: 'ep01.mp4',
        covers: { '3x4': 'ep01-cover-3x4.png' },
        duration_sec: 125,
      }),
      clock,
      clock,
    );
    raw.close();

    const migratedStore = new CreationStudioStore({
      databasePath: legacyDbPath,
      sql,
      now: () => clock,
      deviceHint: () => 'macbook-pro',
    });

    const list = await migratedStore.execute({ operation: 'list_works' });
    expect(list.ok).toBe(true);
    expect(list.works).toHaveLength(1);
    expect(list.works?.[0].production_meta).toMatchObject({ duration_sec: 125 });
    expect(list.works?.[0].artifacts.map((a) => a.role)).toEqual(['video', 'cover']);

    const asset = await migratedStore.execute({
      operation: 'upsert_asset',
      asset: { kind: 'template', title: '升级后可写资产' },
    });
    expect(asset.ok).toBe(true);
    expect((await migratedStore.execute({ operation: 'list_assets' })).assets).toHaveLength(1);

    const tpl = await migratedStore.execute({
      operation: 'upsert_template',
      template: { id: 'naval/v2', series_id: 'naval', version: 'V2', title: '重制版模板', content_md: '# V2' },
    });
    expect(tpl.ok).toBe(true);
    const linked = await migratedStore.execute({
      operation: 'upsert_work',
      work: { id: 'naval/ep01', template_id: 'naval/v2' },
    });
    expect(linked.work?.template_id).toBe('naval/v2');
  });

  it('manages versioned templates, links playback metrics with V1->V2 lineage, aggregates performance, and unlinks safely on delete', async () => {
    const t1 = await store.execute({
      operation: 'upsert_template',
      template: {
        id: 'naval/v2',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        version: 'V2',
        title: '9:16 双画布重制版',
        summary: '原生 9:16 双画布、4 组编辑插画',
        content_md: '## V2 结构\n- 9:16 双画布',
        status: 'archived',
      },
    });
    expect(t1.ok).toBe(true);

    const t2 = await store.execute({
      operation: 'upsert_template',
      template: {
        id: 'naval/v3',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        version: 'V3',
        title: '黄金 5 秒反差开场',
        summary: '黄金 5 秒零术语反差开场、整集一次配音',
        content_md: '## V3 黄金 5 秒\n- 零术语反差开场',
        parent_template_id: 'naval/v2',
        status: 'active',
      },
    });
    expect(t2.ok).toBe(true);
    expect(suggestNextTemplateVersion('V3')).toBe('V4');
    expect(suggestNextTemplateVersion('V3.1')).toBe('V3.2');

    // omit_content strips markdown bodies while keeping template metadata intact
    const summaries = await store.execute({ operation: 'list_templates', omit_content: true });
    expect(summaries.templates?.find((tpl) => tpl.id === 'naval/v3')).toMatchObject({
      version: 'V3',
      title: '黄金 5 秒反差开场',
      content_md: '',
    });
    const fullList = await store.execute({ operation: 'list_templates' });
    expect(fullList.templates?.find((tpl) => tpl.id === 'naval/v3')?.content_md).toContain('零术语反差开场');

    // Create ep01 (V2) and ep04 (V3, remade from V2 -> "V2→V3")
    await store.execute({
      operation: 'upsert_work',
      work: {
        id: 'naval/ep01',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        slug: 'ep01',
        title: '财富不等于金钱',
        stage: 'published',
        template_id: 'naval/v2',
        production_meta: { duration_sec: 400 },
      },
    });
    await store.execute({
      operation: 'upsert_work',
      work: {
        id: 'naval/ep04',
        kind: 'video',
        series_id: 'naval',
        series_title: '纳瓦尔宝典',
        slug: 'ep04',
        title: '杠杆的真相',
        stage: 'published',
        template_id: 'naval/v3',
        previous_template_id: 'naval/v2',
        production_meta: { duration_sec: 380 },
      },
    });

    const pub1 = await store.execute({
      operation: 'upsert_publication',
      publication: { work_id: 'naval/ep01', platform: 'douyin', status: 'published', published_at: clock - 40 * 3_600_000 },
    });
    const pub4 = await store.execute({
      operation: 'upsert_publication',
      publication: { work_id: 'naval/ep04', platform: 'douyin', status: 'published', published_at: clock - 20 * 3_600_000 },
    });
    const pub4Bili = await store.execute({
      operation: 'upsert_publication',
      publication: { work_id: 'naval/ep04', platform: 'bilibili', status: 'published', published_at: clock - 58 * 3_600_000 },
    });

    await store.execute({
      operation: 'record_metrics',
      entries: [
        {
          publication_id: pub1.publication!.id,
          captured_at: clock,
          views: 400,
          likes: 18,
          favorites: 2,
          new_followers: 2,
          avg_watch_sec: 12,
          completion_rate: 0.88,
          platform_extra: { two_sec_bounce_rate: 54.84, five_sec_completion_rate: 18.72 },
        },
        {
          publication_id: pub4.publication!.id,
          captured_at: clock,
          views: 728,
          likes: 19,
          favorites: 9,
          new_followers: 2,
          avg_watch_sec: 21,
          completion_rate: 0.8,
          platform_extra: { two_sec_bounce_rate: 40.41, five_sec_completion_rate: 23.5, feed_ratio: 93.5 },
        },
        {
          publication_id: pub4Bili.publication!.id,
          captured_at: clock,
          views: 9,
          likes: 1,
          favorites: 0,
          new_followers: 0,
        },
      ],
    });

    const filteredWorks = await store.execute({ operation: 'list_works', template_id: 'naval/v3' });
    expect(filteredWorks.works?.map((w) => w.id)).toEqual(['naval/ep04']);

    const metrics = await store.execute({ operation: 'query_metrics', mode: 'latest', series_id: 'naval' });
    const row4 = metrics.comparisons?.find((c) => c.work_id === 'naval/ep04' && c.platform === 'douyin');
    expect(row4).toMatchObject({
      template_id: 'naval/v3',
      template_version: 'V3',
      previous_template_id: 'naval/v2',
      previous_template_version: 'V2',
      duration_sec: 380,
    });
    expect(formatTemplateVersionPair(row4?.template_version, row4?.previous_template_version)).toBe('V2→V3');

    // Cross-platform rollup merges Douyin (728) + Bilibili (9) into 1 work sample (737) without diluting 2s/5s
    const workRollups = aggregateComparisonRowsByWork(metrics.comparisons ?? []);
    const ep04Summary = workRollups.find((w) => w.work_id === 'naval/ep04');
    expect(ep04Summary?.platforms).toHaveLength(2);
    expect(ep04Summary?.row.snapshot.views).toBe(737);
    expect(ep04Summary?.row.snapshot.platform_extra.two_sec_bounce_rate).toBe(40.41);

    const listedTemplates = (await store.execute({ operation: 'list_templates', series_id: 'naval' })).templates ?? [];
    const aggs = computeTemplateAggregates(metrics.comparisons ?? [], listedTemplates);
    expect(aggs).toHaveLength(2);
    const v3Agg = aggs.find((a) => a.template_id === 'naval/v3');
    expect(v3Agg).toMatchObject({
      sample_count: 1,
      total_views: 737,
      avg_views: 737,
      avg_feed_ratio: 93.5,
      avg_two_sec_bounce: 40.41,
      avg_two_sec_retention: 59.59,
      avg_five_sec_completion: 23.5,
      avg_watch_sec: 21,
    });
    expect(v3Agg?.avg_watch_ratio).toBeCloseTo(5.53, 1);

    // Deleting a template unlinks works & child templates safely without deleting works
    await store.execute({ operation: 'delete_template', id: 'naval/v2' });
    const afterWork1 = await store.execute({ operation: 'get_work', id: 'naval/ep01' });
    const afterWork4 = await store.execute({ operation: 'get_work', id: 'naval/ep04' });
    const afterT3 = await store.execute({ operation: 'get_template', id: 'naval/v3' });
    expect(afterWork1.detail?.work.template_id).toBeNull();
    expect(afterWork4.detail?.work.previous_template_id).toBeNull();
    expect(afterWork4.detail?.work.template_id).toBe('naval/v3');
    expect(afterT3.template?.parent_template_id).toBeNull();
  });
});
