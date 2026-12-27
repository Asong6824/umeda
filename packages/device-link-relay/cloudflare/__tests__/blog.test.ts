import { describe, expect, it } from 'vitest';
import { handleBlogRequest } from '../blog';
import type { RelayEnvironment } from '../runtime';
import type { VaultBucket } from '../vault';

function makeMemoryBucket(): { bucket: VaultBucket; objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const bucket: VaultBucket = {
    async put(key, value) {
      objects.set(key, new Uint8Array(value));
    },
    async get(key) {
      const data = objects.get(key);
      if (!data) return null;
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(data);
            controller.close();
          },
        }),
      };
    },
    async list({ prefix }) {
      const list = [...objects.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, bytes]) => ({ key, size: bytes.byteLength }));
      return { objects: list, truncated: false };
    },
    async delete(keys) {
      for (const k of keys) objects.delete(k);
    },
    async head(key) {
      const data = objects.get(key);
      return data ? { size: data.byteLength } : null;
    },
  };
  return { bucket, objects };
}

function makeEnv(bucket: VaultBucket, overrides: Partial<RelayEnvironment> = {}): RelayEnvironment {
  return {
    UMEDA_AUTH_MODE: 'none',
    UMEDA_VAULT: bucket,
    UMEDA_RELAY: {
      idFromName: () => 'id',
      get: () => ({ fetch: async () => new Response('ok') }),
    },
    ...overrides,
  };
}

function makeRelease(rev: string, title: string) {
  const slug = 'tech/ai-engineering/sample';
  return {
    manifest: {
      version: 2,
      rev,
      publishedAt: '2026-12-26T12:00:00.000Z',
      items: [
        {
          slug,
          rel: `${slug}.mdx`,
          data: {
            title,
            date: '2026-12-26',
            author: '阿松',
            tags: ['Agent'],
            excerpt: 'summary',
            coverImage: '',
            pinned: false,
            hidden: false,
            channel: 'tech',
            column: 'ai-engineering',
          },
          components: [],
        },
      ],
      graph: {
        trails: [{ id: 'agent', name: 'Agent', label: 'A', description: 'D', articles: [slug] }],
        relations: [],
      },
    },
    posts: {
      [slug]: {
        rev,
        slug,
        frontmatter: {
          title,
          date: '2026-12-26',
          author: '阿松',
          tags: ['Agent'],
          excerpt: 'summary',
          coverImage: '',
          pinned: false,
          hidden: false,
          channel: 'tech',
          column: 'ai-engineering',
        },
        content: `# ${title}`,
        components: [],
        embeds: [],
      },
    },
  };
}

describe('Cloudflare public blog snapshot handler', () => {
  it('publishes atomically, serves current/post, and rolls back cleanly', async () => {
    const { bucket, objects } = makeMemoryBucket();
    // Seed a private vault object to verify strict isolation
    objects.set('vaults/private/secret.md', new TextEncoder().encode('TOP_SECRET'));
    const env = makeEnv(bucket);

    const r1 = await handleBlogRequest(
      new Request('https://relay.test/api/blog/publish', {
        method: 'POST',
        body: JSON.stringify(makeRelease('rev-1', '第一版')),
      }),
      env,
    );
    expect(r1.status).toBe(200);

    const r2 = await handleBlogRequest(
      new Request('https://relay.test/api/blog/publish', {
        method: 'POST',
        body: JSON.stringify(makeRelease('rev-2', '第二版')),
      }),
      env,
    );
    expect(r2.status).toBe(200);

    // Every written blog object lives strictly under public-blog/
    for (const key of objects.keys()) {
      if (key !== 'vaults/private/secret.md') {
        expect(key.startsWith('public-blog/')).toBe(true);
      }
    }

    const currentRes = await handleBlogRequest(new Request('https://relay.test/api/blog/public/current'), env);
    expect(currentRes.status).toBe(200);
    const currentManifest = (await currentRes.json()) as { rev: string; items: Array<{ data: { title: string } }> };
    expect(currentManifest.rev).toBe('rev-2');
    expect(currentManifest.items[0].data.title).toBe('第二版');

    const postRes = await handleBlogRequest(
      new Request('https://relay.test/api/blog/public/post?slug=tech/ai-engineering/sample'),
      env,
    );
    expect(postRes.status).toBe(200);
    expect(((await postRes.json()) as { content: string }).content).toBe('# 第二版');

    // Rollback to rev-1
    const rbRes = await handleBlogRequest(
      new Request('https://relay.test/api/blog/rollback', {
        method: 'POST',
        body: JSON.stringify({ rev: 'rev-1' }),
      }),
      env,
    );
    expect(rbRes.status).toBe(200);

    const afterRb = await handleBlogRequest(
      new Request('https://relay.test/api/blog/public/post?slug=tech/ai-engineering/sample'),
      env,
    );
    expect(((await afterRb.json()) as { content: string }).content).toBe('# 第一版');
  });

  it('guards draft preview with per-preview random token and rejects traversal/unauthorized reads', async () => {
    const { bucket } = makeMemoryBucket();
    const env = makeEnv(bucket, { UMEDA_BLOG_PUBLIC_TOKEN: 'secret-read-token' });

    // Unauthorized public read rejected when UMEDA_BLOG_PUBLIC_TOKEN is set
    const unauth = await handleBlogRequest(new Request('https://relay.test/api/blog/public/current'), env);
    expect(unauth.status).toBe(401);

    // Path traversal slug rejected
    const traversal = await handleBlogRequest(
      new Request('https://relay.test/api/blog/public/post?slug=../../vaults/private', {
        headers: { 'x-blog-token': 'secret-read-token' },
      }),
      env,
    );
    expect(traversal.status).toBe(400);

    // Malformed percent-encoding returns 400 instead of throwing URIError
    const malformed = await handleBlogRequest(
      new Request('https://relay.test/api/blog/public/posts/%E0%A4%A', {
        headers: { 'x-blog-token': 'secret-read-token' },
      }),
      env,
    );
    expect(malformed.status).toBe(400);

    // Create draft preview
    const createPreview = await handleBlogRequest(
      new Request('https://relay.test/api/blog/preview', {
        method: 'POST',
        body: JSON.stringify({
          post: makeRelease('draft', '未发布草稿').posts['tech/ai-engineering/sample'],
        }),
      }),
      env,
    );
    expect(createPreview.status).toBe(200);
    const { previewId, token } = (await createPreview.json()) as { previewId: string; token: string };

    // Wrong token rejected
    const badToken = await handleBlogRequest(
      new Request(`https://relay.test/api/blog/public/preview/${previewId}`, {
        headers: { 'x-blog-preview-token': 'wrong-token' },
      }),
      env,
    );
    expect(badToken.status).toBe(403);

    // Correct token returns draft
    const goodPreview = await handleBlogRequest(
      new Request(`https://relay.test/api/blog/public/preview/${previewId}`, {
        headers: { 'x-blog-preview-token': token },
      }),
      env,
    );
    expect(goodPreview.status).toBe(200);
    expect(((await goodPreview.json()) as { post: { content: string } }).post.content).toBe('# 未发布草稿');
  });

  it('brokers server-side revalidate, previewUrl assembly, and TOS upload with zero client secrets', async () => {
    const { bucket } = makeMemoryBucket();
    const env = makeEnv(bucket, {
      UMEDA_BLOG_SITE_URL: 'https://asong.one',
      UMEDA_BLOG_REVALIDATE_SECRET: 'rev-sec-1',
      UMEDA_BLOG_PREVIEW_SECRET: 'prev-sec-2',
      UMEDA_TOS_ENDPOINT: 'tos-cn-beijing.volces.com',
      UMEDA_TOS_REGION: 'cn-beijing',
      UMEDA_TOS_BUCKET: 'blog-assets-asong',
      UMEDA_TOS_PUBLIC_BASE_URL: 'https://blog-assets-asong.tos-cn-beijing.volces.com',
      UMEDA_TOS_ACCESS_KEY: 'ak_cloud',
      UMEDA_TOS_SECRET_KEY: 'sk_cloud',
    });

    // Config reports status flags only, never leaks secrets
    const cfgRes = await handleBlogRequest(new Request('https://relay.test/api/blog/config'), env);
    const cfgText = await cfgRes.text();
    expect(cfgRes.status).toBe(200);
    expect(cfgText).not.toContain('rev-sec-1');
    expect(cfgText).not.toContain('sk_cloud');
    expect(JSON.parse(cfgText)).toMatchObject({
      site_url: 'https://asong.one',
      revalidate_configured: true,
      preview_configured: true,
      tos_configured: true,
    });

    // Publish triggers server-side revalidate automatically
    let revalidatedHeader = '';
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://asong.one/api/revalidate') {
        revalidatedHeader = (init?.headers as Record<string, string>)['x-revalidate-secret'] ?? '';
        return Response.json({ revalidated: true });
      }
      if (url.startsWith('https://blog-assets-asong.tos-cn-beijing.volces.com/')) {
        return new Response(null, { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const pubRes = await handleBlogRequest(
      new Request('https://relay.test/api/blog/publish', {
        method: 'POST',
        body: JSON.stringify(makeRelease('rev-broker', '云端托管')),
      }),
      env,
      fakeFetch,
    );
    const pubJson = (await pubRes.json()) as { ok: boolean; revalidated: boolean };
    expect(pubJson.ok).toBe(true);
    expect(pubJson.revalidated).toBe(true);
    expect(revalidatedHeader).toBe('rev-sec-1');

    // Preview returns ready-to-open previewUrl
    const prevRes = await handleBlogRequest(
      new Request('https://relay.test/api/blog/preview', {
        method: 'POST',
        body: JSON.stringify({ post: makeRelease('draft', '草稿').posts['tech/ai-engineering/sample'] }),
      }),
      env,
      fakeFetch,
    );
    const prevJson = (await prevRes.json()) as { previewUrl?: string };
    expect(prevJson.previewUrl).toMatch(/^https:\/\/asong\.one\/api\/preview\?id=.*&token=.*&secret=prev-sec-2$/);

    // Media upload signs & uploads to TOS via Worker secrets
    const pngBase64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64');
    const upRes = await handleBlogRequest(
      new Request('https://relay.test/api/blog/media/upload', {
        method: 'POST',
        body: JSON.stringify({
          data_base64: `data:image/png;base64,${pngBase64}`,
          channel: 'tech',
          slug: 'demo',
        }),
      }),
      env,
      fakeFetch,
    );
    const upJson = (await upRes.json()) as { ok: boolean; media?: { url: string } };
    expect(upRes.status).toBe(200);
    expect(upJson.ok).toBe(true);
    expect(upJson.media?.url).toMatch(/^https:\/\/blog-assets-asong\.tos-cn-beijing\.volces\.com\/blog\/tech\/demo\/[0-9a-f]{16}\.png$/);
  });
});
