import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  buildPublicStampsReleaseBundle,
  nextStampCollectionId,
  normalizeStationId,
  validateStampsRelease,
} from '../stampStudio';
import { CreationStudioStore, type CreationSqlPort } from '../creationStore';

function makeMemorySqlitePort(): CreationSqlPort {
  const db = new DatabaseSync(':memory:');
  return {
    async open() {
      return { ok: true };
    },
    async exec(_dbPath, sql, params = []) {
      const stmt = db.prepare(sql);
      if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql)) {
        return { ok: true, rows: stmt.all(...(params as Array<string | number | null>)) };
      }
      stmt.run(...(params as Array<string | number | null>));
      return { ok: true };
    },
    async batch(_dbPath, statements) {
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
    async migrate(_dbPath, targetVersion, steps) {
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

describe('Stamp Studio domain & SQLite v8 store', () => {
  it('supports station/stamp/bidirectional-route/journey CRUD and cascades station deletion cleanly', async () => {
    const store = new CreationStudioStore({
      databasePath: ':memory:',
      sql: makeMemorySqlitePort(),
    });

    const ibaraki = await store.upsertStation({
      id: 'Ibaraki',
      name: '茨木駅',
      line: '東海道本線（JR京都線）',
      city: '茨木',
      prefecture: '大阪府',
      region: '近畿',
      operator: 'JR西日本',
      lat: 34.8154,
      lng: 135.5623,
    });
    expect(ibaraki.id).toBe('ibaraki');

    await store.upsertStation({
      id: 'kyoto',
      name: '京都駅',
      line: '東海道新幹線',
      city: '京都',
      prefecture: '京都府',
      region: '近畿',
      operator: 'JR西日本',
      lat: 34.9858,
      lng: 135.7588,
    });

    const stamp = await store.upsertStamp({
      id: '090',
      station_id: 'ibaraki',
      date: '2025/05/25',
      images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrw-ibaraki.jpg' },
      story: '茨木站是我最常使用的车站。',
      relation_roles: ['生活主场', '通学必经'],
      linked_post_slugs: ['life/japan/kansai-commute'],
      memories: [{ id: 'm1', date: '2025/06/01', title: '周五梅田吃泰餐', content: '和老学长一起出发' }],
    });
    expect(stamp.relation_roles).toEqual(['生活主场', '通学必经']);

    const stamp2 = await store.upsertStamp({
      station_id: 'kyoto',
      date: '2025/01/23',
      images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrw-kyoto.jpg' },
    });
    expect(stamp2.id).toBe('091');

    await store.upsertStationRoute(
      { from_station_id: 'ibaraki', to_station_id: 'kyoto', route_type: 'railway', line: 'JR京都線', duration: '約25分' },
      true,
    );

    const journey = await store.upsertStampJourney({
      title: '关西通勤记忆',
      date_range: '2025/01 - 2025/05',
      description: '从南草津到茨木再到京都',
      station_ids: ['ibaraki', 'kyoto'],
      linked_post_slugs: ['life/japan/kansai-commute'],
    });

    const state = await store.listStampsState();
    expect(state.stations).toHaveLength(2);
    expect(state.stamps).toHaveLength(2);
    expect(state.routes).toHaveLength(2);
    expect(state.journeys).toHaveLength(1);

    const { validation, bundle } = buildPublicStampsReleaseBundle(state, 'stamps-rev-1', 1_700_000_000_000);
    expect(validation.ok).toBe(true);
    expect(bundle?.stations).toHaveLength(2);
    expect(bundle?.stampRecords[0].relationRoles).toEqual(['生活主场', '通学必经']);
    expect(bundle?.stationRoutes).toHaveLength(2);
    expect(bundle?.journeys[0].title).toBe('关西通勤记忆');

    // Deleting kyoto cascades its stamp, routes, and removes it from journey
    await store.deleteStation('kyoto');
    const afterDelete = await store.listStampsState();
    expect(afterDelete.stations.map((s) => s.id)).toEqual(['ibaraki']);
    expect(afterDelete.stamps.map((s) => s.id)).toEqual(['090']);
    expect(afterDelete.routes).toHaveLength(0);
    expect(afterDelete.journeys.find((j) => j.id === journey.id)?.station_ids).toEqual(['ibaraki']);
  });

  it('catches invalid dates, missing images, and broken station references before publish', () => {
    expect(normalizeStationId('Shin Osaka!')).toBe('shin-osaka');
    expect(nextStampCollectionId([])).toBe('001');

    const report = validateStampsRelease({
      stations: [],
      stamps: [
        {
          id: '001',
          station_id: 'missing-station',
          date: 'bad-date',
          images: { stamp: '' },
          story: '',
          size: 'square',
          relation_roles: [],
          linked_post_slugs: [],
          knowledge_links: [],
          memories: [],
          publish_enabled: true,
          published_rev: null,
          published_at: null,
          updated_at: 0,
        },
      ],
      routes: [],
      journeys: [],
    });

    expect(report.ok).toBe(false);
    expect(report.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['UNKNOWN_STATION_REF', 'INVALID_STAMP_DATE', 'MISSING_STAMP_IMAGE']),
    );
  });
});
