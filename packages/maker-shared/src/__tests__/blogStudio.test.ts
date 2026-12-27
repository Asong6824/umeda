import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BLOG_SITE_SCHEMA,
  buildPublicBlogReleaseBundle,
  extractMdxJsxComponents,
  findArticleReferences,
  stripArticleFromGraph,
  validateBlogArticle,
  type BlogArticleBundle,
  type BlogContentGraph,
} from '../blogStudio';
import {
  parseArticleBundle,
  parseBlogGraph,
  serializeArticleBundle,
  serializeBlogGraph,
} from '../creationVaultSync';

function makeArticle(overrides: Partial<BlogArticleBundle> = {}): BlogArticleBundle {
  return {
    work_id: 'work_1',
    blog_slug: 'tech/ai-engineering/sample-post',
    frontmatter: {
      title: '测试文章',
      date: '2026-12-26',
      author: '阿松',
      tags: ['Agent', '工程'],
      excerpt: '文章摘要',
      coverImage: 'https://blog-assets-asong.tos-cn-beijing.volces.com/cover.png',
      pinned: false,
      hidden: false,
      channel: 'tech',
      column: 'ai-engineering',
      slug: 'sample-post',
    },
    content_md: '## 正文\n\n<FunctionCallingSteps steps={[]} />\n',
    embeds: [],
    media_refs: [],
    publish_enabled: true,
    published_rev: null,
    published_hash: null,
    published_at: null,
    updated_at: 1_700_000_000_000,
    ...overrides,
  };
}

describe('blogStudio domain rules', () => {
  it('extracts PascalCase MDX components while ignoring code blocks and inline code', () => {
    const mdx = [
      'Normal text with `<FakeInline />` inside inline code.',
      '```tsx',
      '<InsideCodeFence prop={1} />',
      '```',
      '<InlineExplanation explanation="ok">hello</InlineExplanation>',
      '<KosWhiteboard id="wb-1" height={500} />',
      '<ArticleWidget id="w-1" />',
      '<div className="html-tag">ignored</div>',
    ].join('\n');

    expect(extractMdxJsxComponents(mdx)).toEqual([
      'ArticleWidget',
      'InlineExplanation',
      'KosWhiteboard',
    ]);
  });

  it('rejects invalid channel/column, deprecated tags, 2-segment route conflicts, and unknown MDX components', () => {
    const bad = makeArticle({
      blog_slug: 'life/japan',
      frontmatter: {
        title: '坏文章',
        date: '2026-12-26',
        author: '阿松',
        tags: ['智能体', 'skill', 'skill'],
        excerpt: '',
        coverImage: '/images/local.png',
        pinned: false,
        hidden: false,
        channel: 'tech',
        column: 'non-existent',
        slug: 'japan',
      },
      content_md: '<UnregisteredWidget />',
    });

    const report = validateBlogArticle(bad, DEFAULT_BLOG_SITE_SCHEMA);
    expect(report.ok).toBe(false);
    const codes = new Set(report.errors.map((e) => e.code));
    expect(codes.has('COLUMN_INVALID')).toBe(true);
    expect(codes.has('ROUTE_CONFLICT')).toBe(true);
    expect(codes.has('TAG_DEPRECATED')).toBe(true);
    expect(codes.has('TAG_DUPLICATE')).toBe(true);
    expect(codes.has('UNKNOWN_MDX_COMPONENT')).toBe(true);
    expect(report.warnings.some((w) => w.code === 'LOCAL_COVER_IMAGE')).toBe(true);
  });

  it('builds atomic public release excluding drafts/hidden posts and sanitizing embeds', () => {
    const pubArt = makeArticle({
      embeds: [
        {
          id: 'wb-1',
          kind: 'whiteboard',
          title: '架构图',
          height: 480,
          version: 1,
          source_board_label: '私有KOS白板路径',
          snapshot: { version: 1, exported_at: 100, items: [], links: [] },
          updated_at: 100,
        },
        {
          id: 'w-1',
          kind: 'widget',
          title: '演示组件',
          height: 360,
          version: 1,
          source_code: 'private source',
          bundle_html: '<div>safe</div>',
          updated_at: 100,
        },
      ],
    });
    const draftArt = makeArticle({
      work_id: 'work_draft',
      blog_slug: 'tech/general/draft-only',
      publish_enabled: false,
      frontmatter: { ...pubArt.frontmatter, title: '草稿', column: 'general', slug: 'draft-only' },
    });
    const hiddenArt = makeArticle({
      work_id: 'work_hidden',
      blog_slug: 'tech/general/hidden-post',
      publish_enabled: true,
      frontmatter: { ...pubArt.frontmatter, title: '隐藏', column: 'general', slug: 'hidden-post', hidden: true },
    });

    const graph: BlogContentGraph = {
      trails: [
        {
          id: 'agent-engineering',
          name: 'Agent 工程',
          label: '概念 · 工具',
          description: 'desc',
          articles: [pubArt.blog_slug],
        },
      ],
      relations: [],
      updated_at: 100,
    };

    const { validation, bundle } = buildPublicBlogReleaseBundle(
      [pubArt, draftArt, hiddenArt],
      graph,
      DEFAULT_BLOG_SITE_SCHEMA,
      'rev-001',
      1_700_000_000_000,
    );
    expect(validation.ok).toBe(true);
    expect(bundle).not.toBeNull();
    expect(bundle!.manifest.items).toHaveLength(1);
    expect(bundle!.manifest.items[0].slug).toBe(pubArt.blog_slug);
    expect(Object.keys(bundle!.posts)).toEqual([pubArt.blog_slug]);

    const publishedEmbeds = bundle!.posts[pubArt.blog_slug].embeds;
    expect(publishedEmbeds).toHaveLength(2);
    expect('source_board_label' in publishedEmbeds[0]).toBe(false);
    expect('source_code' in publishedEmbeds[1]).toBe(false);
  });

  it('detects and strips dangling graph references before delete/hide', () => {
    const a1 = makeArticle({ work_id: 'w1', blog_slug: 'tech/ai-engineering/a1' });
    const a2 = makeArticle({
      work_id: 'w2',
      blog_slug: 'tech/ai-engineering/a2',
      frontmatter: {
        ...a1.frontmatter,
        slug: 'a2',
        nextReads: [{ slug: 'tech/ai-engineering/a1', reason: '前文' }],
      },
    });
    const graph: BlogContentGraph = {
      trails: [{ id: 't1', name: 'T1', label: 'L', description: 'D', articles: ['tech/ai-engineering/a1', 'tech/ai-engineering/a2'] }],
      relations: [{ from: 'tech/ai-engineering/a1', to: 'tech/ai-engineering/a2', type: 'sequence', reason: '顺序' }],
      updated_at: 1,
    };

    const refs = findArticleReferences('tech/ai-engineering/a1', graph, [a1, a2]);
    expect(refs).toEqual({
      trailIds: ['t1'],
      relationCount: 1,
      nextReadReferrers: ['tech/ai-engineering/a2'],
    });

    const cleaned = stripArticleFromGraph('tech/ai-engineering/a1', graph, 2);
    expect(cleaned.trails[0].articles).toEqual(['tech/ai-engineering/a2']);
    expect(cleaned.relations).toHaveLength(0);
  });

  it('round-trips article bundle and blog graph vault sync payloads', () => {
    const art = makeArticle();
    const parsedArt = parseArticleBundle(serializeArticleBundle(art), art.work_id);
    expect(parsedArt).toEqual(art);

    const graph: BlogContentGraph = {
      trails: [{ id: 't1', name: 'N', label: 'L', description: 'D', articles: [art.blog_slug] }],
      relations: [],
      updated_at: 42,
    };
    expect(parseBlogGraph(serializeBlogGraph(graph))).toEqual(graph);
  });
});
