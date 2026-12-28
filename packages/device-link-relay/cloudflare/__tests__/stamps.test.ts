import { describe, expect, it } from 'vitest';
import type { PublicStampsReleaseBundle } from '@umeda/maker-shared/stamp-studio';
import type { RelayEnvironment } from '../runtime';
import { handleStampsRequest } from '../stamps';

type VaultBucket = NonNullable<RelayEnvironment['UMEDA_VAULT']>;
type VaultObject = NonNullable<Awaited<ReturnType<VaultBucket['get']>>>;

function makeMemoryBucket(): { bucket: VaultBucket; objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const bucket: VaultBucket = {
    async head(key: string) {
      const data = objects.get(key);
      return data ? { size: data.byteLength } : null;
    },
    async get(key: string): Promise<VaultObject | null> {
      const data = objects.get(key);
      if (!data) return null;
      return {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(data);
            controller.close();
          },
        }),
      };
    },
    async put(key: string, value: ArrayBuffer | ArrayBufferView): Promise<void> {
      const bytes = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      objects.set(key, bytes.slice());
    },
    async delete(key: string | string[]): Promise<void> {
      const keys = Array.isArray(key) ? key : [key];
      for (const k of keys) objects.delete(k);
    },
    async list(options?: { prefix?: string; cursor?: string }) {
      const prefix = options?.prefix ?? '';
      const matched = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.byteLength }));
      return { objects: matched, truncated: false };
    },
  };
  return { bucket, objects };
}

function makeEnv(bucket: VaultBucket, extra: Partial<RelayEnvironment> = {}): RelayEnvironment {
  return {
    UMEDA_RELAY: {} as RelayEnvironment['UMEDA_RELAY'],
    UMEDA_VAULT: bucket,
    UMEDA_AUTH_MODE: 'none',
    ...extra,
  };
}

function makeRelease(rev: string, story: string): PublicStampsReleaseBundle {
  return {
    schemaVersion: 1,
    rev,
    publishedAt: 1_700_000_000_000,
    stations: [
      { id: 'ibaraki', name: '茨木駅', line: 'JR京都線', city: '茨木', prefecture: '大阪府', region: '近畿' },
    ],
    stampRecords: [
      {
        id: '090',
        stationId: 'ibaraki',
        date: '2025/05/25',
        images: { stamp: 'https://blog-assets-asong.tos-cn-beijing.volces.com/life/train/stamp/jrw-ibaraki.jpg' },
        story,
        size: 'square',
        relationRoles: ['生活主场'],
      },
    ],
    stationRoutes: [],
    journeys: [],
  };
}

describe('Cloudflare public stamps snapshot handler', () => {
  it('publishes atomically under public-stamps/, serves current, and rolls back cleanly', async () => {
    const { bucket, objects } = makeMemoryBucket();
    objects.set('vault-v1/private/note.md', new TextEncoder().encode('PRIVATE'));
    const env = makeEnv(bucket);

    const p1 = await handleStampsRequest(
      new Request('https://relay.test/api/stamps/publish', {
        method: 'POST',
        body: JSON.stringify(makeRelease('stamps-rev-1', '第一版故事')),
      }),
      env,
    );
    expect(p1.status).toBe(200);

    const p2 = await handleStampsRequest(
      new Request('https://relay.test/api/stamps/publish', {
        method: 'POST',
        body: JSON.stringify(makeRelease('stamps-rev-2', '第二版故事')),
      }),
      env,
    );
    expect(p2.status).toBe(200);

    for (const key of objects.keys()) {
      if (key !== 'vault-v1/private/note.md') {
        expect(key.startsWith('public-stamps/')).toBe(true);
      }
    }

    const cur = await handleStampsRequest(new Request('https://relay.test/api/stamps/public/current'), env);
    expect(cur.status).toBe(200);
    const curData = (await cur.json()) as PublicStampsReleaseBundle;
    expect(curData.stampRecords[0].story).toBe('第二版故事');

    const rb = await handleStampsRequest(
      new Request('https://relay.test/api/stamps/rollback', {
        method: 'POST',
        body: JSON.stringify({ rev: 'stamps-rev-1' }),
      }),
      env,
    );
    expect(rb.status).toBe(200);

    const afterRb = await handleStampsRequest(new Request('https://relay.test/api/stamps/public/current'), env);
    const afterData = (await afterRb.json()) as PublicStampsReleaseBundle;
    expect(afterData.stampRecords[0].story).toBe('第一版故事');
  });

  it('uploads station stamp photos to Volcengine TOS under life/train/ prefix', async () => {
    const { bucket } = makeMemoryBucket();
    const env = makeEnv(bucket, {
      UMEDA_TOS_ACCESS_KEY: 'test-ak',
      UMEDA_TOS_SECRET_KEY: 'test-sk',
      UMEDA_TOS_ENDPOINT: 'tos-cn-beijing.volces.com',
      UMEDA_TOS_REGION: 'cn-beijing',
      UMEDA_TOS_BUCKET: 'blog-assets-asong',
      UMEDA_TOS_PUBLIC_BASE_URL: 'https://blog-assets-asong.tos-cn-beijing.volces.com',
    });

    let capturedUrl = '';
    const fakeFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(null, { status: 200 });
    };

    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const res = await handleStampsRequest(
      new Request('https://relay.test/api/stamps/media/upload', {
        method: 'POST',
        body: JSON.stringify({
          data_base64: pngBytes.toString('base64'),
          file_name: 'osaka.png',
          mime_type: 'image/png',
          station_id: 'osaka',
          slot: 'stamp',
        }),
      }),
      env,
      fakeFetch,
    );

    expect(res.status).toBe(200);
    expect(capturedUrl).toMatch(
      /^https:\/\/blog-assets-asong\.tos-cn-beijing\.volces\.com\/life\/train\/stamp\/osaka\/[0-9a-f]{16}\.png$/,
    );
  });
});
