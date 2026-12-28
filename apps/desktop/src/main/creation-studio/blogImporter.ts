import * as fs from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import {
  DEFAULT_BLOG_SITE_SCHEMA,
  normalizeNextReads,
  type BlogContentGraph,
  type BlogFrontmatter,
  type BlogRelation,
  type BlogSiteSchema,
  type BlogTrail,
} from '@umeda/maker-shared/blog-studio';
import type { CreationStudioStore } from './store';

export interface LocalBlogImportResult {
  imported_count: number;
  skipped_count: number;
  imported_trails: number;
  imported_relations: number;
}

const KNOWN_FM_KEYS = new Set([
  'title',
  'date',
  'author',
  'tags',
  'excerpt',
  'coverImage',
  'pinned',
  'hidden',
  'channel',
  'column',
  'slug',
  'columnSlug',
  'nextReads',
]);

async function walkMdxFiles(dir: string, root: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walkMdxFiles(full, root)));
    } else if (entry.isFile() && /\.mdx$/i.test(entry.name)) {
      out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

/**
 * Safely extract a TS array literal (e.g. `export const CONTENT_GRAPH_TRAILS: ... = [ ... ];`)
 * without executing arbitrary code, by converting single-quoted / trailing-comma JS literal blocks.
 */
export function extractTsExportedArray<T>(source: string, exportName: string): T[] {
  const markerRe = new RegExp(`export\\s+const\\s+${exportName}\\b[^=]*=\\s*\\[`);
  const match = markerRe.exec(source);
  if (!match) return [];
  const startIdx = match.index + match[0].length - 1;

  // Walk balanced brackets while skipping string literals and comments
  let depth = 0;
  let inStr: '"' | "'" | '`' | null = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let endIdx = -1;

  for (let i = startIdx; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        endIdx = i;
        break;
      }
    }
  }

  if (endIdx < 0) return [];
  const literal = source.slice(startIdx, endIdx + 1);

  // Character-level normalization from TS array/object literal to strict JSON:
  // - Preserves strings verbatim (including "https://..." without stripping "//")
  // - Converts single-quoted TS strings ('...') to valid double-quoted JSON strings
  // - Strips // and /* */ comments only outside strings
  // - Quotes bare object property keys only outside strings
  let out = '';
  let i = 0;
  while (i < literal.length) {
    const ch = literal[i];
    const next = literal[i + 1];

    // Comments outside strings
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < literal.length && literal[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < literal.length && !(literal[i] === '*' && literal[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Double-quoted string: copy verbatim
    if (ch === '"') {
      out += '"';
      i += 1;
      while (i < literal.length) {
        const sc = literal[i];
        if (sc === '\\' && i + 1 < literal.length) {
          out += sc + literal[i + 1];
          i += 2;
          continue;
        }
        out += sc;
        i += 1;
        if (sc === '"') break;
      }
      continue;
    }

    // Single-quoted string: convert to valid JSON double-quoted string
    if (ch === "'") {
      out += '"';
      i += 1;
      while (i < literal.length) {
        const sc = literal[i];
        if (sc === '\\' && i + 1 < literal.length) {
          const esc = literal[i + 1];
          if (esc === "'") out += "'";
          else out += `\\${esc}`;
          i += 2;
          continue;
        }
        if (sc === '"') {
          out += '\\"';
          i += 1;
          continue;
        }
        if (sc === "'") {
          out += '"';
          i += 1;
          break;
        }
        out += sc;
        i += 1;
      }
      continue;
    }

    // Bare identifier key before ':' (outside strings)
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < literal.length && /[A-Za-z0-9_$]/.test(literal[j])) j += 1;
      const ident = literal.slice(i, j);
      let k = j;
      while (k < literal.length && /\s/.test(literal[k])) k += 1;
      if (literal[k] === ':') {
        out += JSON.stringify(ident);
        i = j;
        continue;
      }
      out += ident;
      i = j;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Strip trailing commas before ] or } (safe because strings can't match unquoted structural closers inside a second pass? Wait: let's do it cleanly by checking outside strings!)
  let cleaned = '';
  let inDbl = false;
  for (let p = 0; p < out.length; p += 1) {
    const c = out[p];
    if (inDbl) {
      cleaned += c;
      if (c === '\\' && p + 1 < out.length) {
        cleaned += out[p + 1];
        p += 1;
      } else if (c === '"') {
        inDbl = false;
      }
      continue;
    }
    if (c === '"') {
      inDbl = true;
      cleaned += c;
      continue;
    }
    if (c === ',') {
      let q = p + 1;
      while (q < out.length && /\s/.test(out[q])) q += 1;
      if (out[q] === '}' || out[q] === ']') continue;
    }
    cleaned += c;
  }

  try {
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export async function parseLocalBlogSchema(repoPath: string): Promise<BlogSiteSchema> {
  const schema: BlogSiteSchema = {
    ...DEFAULT_BLOG_SITE_SCHEMA,
    fetched_at: Date.now(),
  };

  // Extract registered MDX component names from src/lib/article/mdx-component-manifest.ts
  try {
    const manifestSrc = await fs.readFile(
      path.join(repoPath, 'src', 'lib', 'article', 'mdx-component-manifest.ts'),
      'utf8',
    );
    const names = extractTsExportedArray<string>(manifestSrc, 'ARTICLE_MDX_COMPONENT_NAMES');
    if (names.length > 0) {
      schema.mdx_components = names.filter((n): n is string => typeof n === 'string');
    }
  } catch {
    // Keep default fallback
  }

  return schema;
}

export async function parseLocalContentGraph(repoPath: string): Promise<BlogContentGraph | null> {
  try {
    const src = await fs.readFile(path.join(repoPath, 'src', 'data', 'content-graph.ts'), 'utf8');
    const trails = extractTsExportedArray<BlogTrail>(src, 'CONTENT_GRAPH_TRAILS');
    const relations = extractTsExportedArray<BlogRelation>(src, 'CONTENT_GRAPH_RELATIONS');
    if (trails.length === 0 && relations.length === 0) return null;
    return { trails, relations, updated_at: Date.now() };
  } catch {
    return null;
  }
}

/**
 * Read-only lossless import of an existing local `personalsite` repository into Creation Studio.
 * Never modifies or deletes any file in `repoPath`.
 */
export async function importLocalBlogRepo(
  store: CreationStudioStore,
  repoPath: string,
  options?: { siteUrl?: string; overwriteExisting?: boolean },
): Promise<LocalBlogImportResult> {
  const postsDir = path.join(repoPath, 'content', 'blog');
  const relFiles = await walkMdxFiles(postsDir, postsDir);
  if (relFiles.length === 0) {
    throw new Error(`未在 ${postsDir} 中找到任何 .mdx 博客文章。`);
  }

  const existingBundles = await store.listArticleBundles(false);
  const existingBySlug = new Map(existingBundles.map((b) => [b.blog_slug, b]));

  let imported = 0;
  let skipped = 0;

  for (const rel of relFiles) {
    const fullPath = path.join(postsDir, rel);
    const raw = await fs.readFile(fullPath, 'utf8');
    const { data, content } = matter(raw);
    const fmData = (data ?? {}) as Record<string, unknown>;

    const pathSlug = rel.replace(/\.mdx$/i, '');
    const dir = path.posix.dirname(rel);
    const fmSlug = typeof fmData.slug === 'string' ? fmData.slug.trim() : '';
    const slug = fmSlug && !/[\\/]/.test(fmSlug) && !fmSlug.startsWith('.')
      ? (dir === '.' ? fmSlug : `${dir}/${fmSlug}`)
      : pathSlug;

    const existing = existingBySlug.get(slug);
    if (existing && !options?.overwriteExisting) {
      skipped += 1;
      continue;
    }

    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fmData)) {
      if (!KNOWN_FM_KEYS.has(k) && v !== undefined) extra[k] = v;
    }

    const rawDate = fmData.date instanceof Date
      ? fmData.date.toISOString().slice(0, 10)
      : typeof fmData.date === 'string'
        ? fmData.date.trim()
        : new Date().toISOString().slice(0, 10);

    const channel = typeof fmData.channel === 'string' ? fmData.channel.trim() : (pathSlug.split('/')[0] || 'tech');
    const column = typeof fmData.column === 'string' ? fmData.column.trim() : (pathSlug.split('/')[1] || 'general');
    const leafSlug = slug.split('/').pop() || slug;
    const title = typeof fmData.title === 'string' && fmData.title.trim() ? fmData.title.trim() : leafSlug;
    const tags = Array.isArray(fmData.tags)
      ? fmData.tags.map((t) => String(t).trim()).filter(Boolean)
      : [];

    const frontmatter: BlogFrontmatter = {
      title,
      date: rawDate,
      author: typeof fmData.author === 'string' && fmData.author.trim() ? fmData.author.trim() : '阿松',
      tags,
      excerpt: typeof fmData.excerpt === 'string' ? fmData.excerpt : '',
      coverImage: typeof fmData.coverImage === 'string' ? fmData.coverImage : '',
      pinned: Boolean(fmData.pinned),
      hidden: Boolean(fmData.hidden),
      channel,
      column,
      slug: leafSlug,
      ...(typeof fmData.columnSlug === 'string' && fmData.columnSlug.trim() ? { columnSlug: fmData.columnSlug.trim() } : {}),
      ...(fmData.nextReads ? { nextReads: normalizeNextReads(fmData.nextReads) } : {}),
      ...(Object.keys(extra).length > 0 ? { extra } : {}),
    };

    const workId = existing?.work_id ?? `blog/${slug}`;
    const seriesId = `blog-${channel}`;
    const seriesTitle = DEFAULT_BLOG_SITE_SCHEMA.channels[channel]?.name
      ? `个人博客 · ${DEFAULT_BLOG_SITE_SCHEMA.channels[channel].name}`
      : `个人博客 · ${channel}`;

    await store.upsertWork({
      id: workId,
      kind: 'article',
      series_id: seriesId,
      series_title: seriesTitle,
      slug: leafSlug,
      title,
      summary: frontmatter.excerpt,
      stage: frontmatter.hidden ? 'drafting' : 'published',
      tags,
      production_meta: {
        blog_channel: channel,
        blog_column: column,
        blog_slug: slug,
      },
    });

    await store.upsertArticleBundle({
      work_id: workId,
      blog_slug: slug,
      frontmatter,
      content_md: content.replace(/^\n+/, ''),
      publish_enabled: true,
    });

    const parsedPublishedAt = Date.parse(`${rawDate}T00:00:00+08:00`);
    const platformUrl = options?.siteUrl
      ? `${options.siteUrl.replace(/\/+$/, '')}/blog/${slug}`
      : `/blog/${slug}`;

    await store.upsertPublication({
      work_id: workId,
      platform: 'personal_blog',
      status: frontmatter.hidden ? 'draft' : 'published',
      platform_title: title,
      caption: frontmatter.excerpt,
      tags,
      platform_item_id: slug,
      platform_url: platformUrl,
      published_at: Number.isFinite(parsedPublishedAt) ? parsedPublishedAt : Date.now(),
    });

    imported += 1;
  }

  // Import content graph and local schema
  const localSchema = await parseLocalBlogSchema(repoPath);
  await store.saveBlogSiteSchema(localSchema);

  let importedTrails = 0;
  let importedRelations = 0;
  const graph = await parseLocalContentGraph(repoPath);
  if (graph) {
    await store.updateBlogGraph({
      trails: graph.trails,
      relations: graph.relations,
    });
    importedTrails = graph.trails.length;
    importedRelations = graph.relations.length;
  }

  return {
    imported_count: imported,
    skipped_count: skipped,
    imported_trails: importedTrails,
    imported_relations: importedRelations,
  };
}
