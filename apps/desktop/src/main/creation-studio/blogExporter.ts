import * as fs from 'node:fs/promises';
import path from 'node:path';
import { serializeBlogMdx } from '@umeda/maker-shared/blog-studio';
import type { CreationStudioStore } from './store';

export interface ExportBlogArchiveOptions {
  includeUnpublished?: boolean;
}

export interface ExportBlogArchiveResult {
  exported_count: number;
  exported_dir: string;
  exported_graph_path: string;
}

/**
 * Exports blog articles as standard `.mdx` files (matching personalsite's
 * `content/blog/<channel>/<column>/<slug>.mdx` layout), plus `content-graph.json`
 * and per-article embed snapshots (`embeds/<slug>.json`) into `targetDir`.
 *
 * Never deletes existing files in `targetDir`.
 */
export async function exportBlogArchiveToDir(
  store: CreationStudioStore,
  targetDir: string,
  options: ExportBlogArchiveOptions = {},
): Promise<ExportBlogArchiveResult> {
  const rootDir = path.resolve(targetDir);
  const blogRoot = path.join(rootDir, 'content', 'blog');
  const embedsRoot = path.join(rootDir, 'content', 'embeds');
  await fs.mkdir(blogRoot, { recursive: true });

  const [bundles, graph] = await Promise.all([
    store.listArticleBundles(true),
    store.getBlogGraph(),
  ]);

  let exportedCount = 0;
  for (const bundle of bundles) {
    if (!options.includeUnpublished && !bundle.publish_enabled) continue;
    const normalizedSlug = bundle.blog_slug.replace(/^\/+|\/+$/g, '');
    if (!normalizedSlug || normalizedSlug.includes('..')) continue;

    const mdxPath = path.resolve(blogRoot, `${normalizedSlug}.mdx`);
    if (!mdxPath.startsWith(`${blogRoot}${path.sep}`)) continue;

    await fs.mkdir(path.dirname(mdxPath), { recursive: true });
    await fs.writeFile(mdxPath, serializeBlogMdx(bundle.frontmatter, bundle.content_md), 'utf8');
    exportedCount += 1;

    if (bundle.embeds.length > 0) {
      const embedPath = path.resolve(embedsRoot, `${normalizedSlug}.json`);
      if (embedPath.startsWith(`${embedsRoot}${path.sep}`)) {
        await fs.mkdir(path.dirname(embedPath), { recursive: true });
        await fs.writeFile(embedPath, JSON.stringify(bundle.embeds, null, 2), 'utf8');
      }
    }
  }

  const graphPath = path.join(rootDir, 'content-graph.json');
  await fs.writeFile(
    graphPath,
    JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        trails: graph.trails,
        relations: graph.relations,
      },
      null,
      2,
    ),
    'utf8',
  );

  return {
    exported_count: exportedCount,
    exported_dir: rootDir,
    exported_graph_path: graphPath,
  };
}
