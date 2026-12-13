import { parseMetadata, patchMarkdown, splitMarkdown } from '../documents';
import { LEGACY_INBOX_ROOT, MATERIALS_ROOT } from './paths';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export const WEB_CLIP_PREFIX = 'UMEDA_WEB_CLIP_V1\n';
export const WEB_CLIP_TEXT_LIMIT = 45_000;
export const WEB_CLIP_INBOX = LEGACY_INBOX_ROOT;
export const WEB_CLIP_STORAGE = MATERIALS_ROOT;
const IMAGE_LIMIT = 12;
export type WebClipKind = 'link' | 'excerpt' | 'text';
export const webClipRank: Record<WebClipKind, number> = { link: 0, excerpt: 1, text: 2 };
interface WebClipImage { url: string; alt: string; at: number }
export interface WebClip {
  url: string;
  kind: WebClipKind;
  title?: string;
  text?: string;
  images?: WebClipImage[];
  author?: string;
  publishedAt?: string;
}
export interface WebClipResult {
  vaultId: string;
  path: string;
  kind: WebClipKind;
  outcome: 'saved' | 'enriched' | 'existing';
}

const xHosts = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const tracking = /^(utm_[\w-]+|fbclid|gclid|igshid|mc_eid)$/i;
const sensitive = /^(access[-_]?token|refresh[-_]?token|id[-_]?token|auth[-_]?token|token|api[-_]?key|signature|x-amz-.+|x-goog-.+)$/i;
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const cleanText = (value: string) => value.replace(controls, '').replace(/\r\n?/g, '\n');

// The extension applies the same bounds before handoff, but the receiver
// still validates imported/clipboard data independently. Never fetch here.
function webClipImageUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1200 || !/^https:\/\//i.test(value) || /\s/.test(value)) return null;
  if (!source(value)) return null;
  // Keep non-secret CDN query parameters intact, including size/format.
  const url = new URL(value);
  if (url.port || !/\.[a-z][a-z0-9-]*$/i.test(url.hostname)
    || /\.(?:localhost|local|internal|lan|home|test|invalid)$/i.test(url.hostname)
    || [...url.searchParams.keys()].some(key => /^(sign|sig|auth|authorization|key-pair-id|policy)$/i.test(key))) return null;
  url.hash = '';
  return url.href.length <= 1200 ? url.href : null;
}

const imageId = (url: string) => bytesToHex(sha256(new TextEncoder().encode(url)));
function imageIds(meta: Record<string, unknown>): string[] {
  return Array.isArray(meta.clip_images) ? meta.clip_images.slice(0, IMAGE_LIMIT)
    .filter((value): value is string => typeof value === 'string' && /^[\da-f]{64}$/.test(value)) : [];
}
export function hasNewWebClipImages(clip: WebClip, meta: Record<string, unknown>): boolean {
  if (!clip.images?.length) return false;
  const ids = new Set(imageIds(meta));
  return ids.size < IMAGE_LIMIT && clip.images.some(image => !ids.has(imageId(image.url)));
}
export function webClipImageResolver(frontmatter: string): (reference: string) => string | null {
  let allowed = new Set<string>();
  try {
    const meta = parseMetadata(frontmatter);
    if (typeof meta.clip_kind === 'string' && source(meta.source_url)) allowed = new Set(imageIds(meta));
  } catch { /* Unrelated or malformed documents do not load external images. */ }
  return reference => {
    if (!allowed.size) return null;
    const url = webClipImageUrl(reference);
    return url && allowed.has(imageId(url)) ? url : null;
  };
}

function source(value: unknown): { url: string; key: string; title: string } | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const input = value.trim();
    if (!/^https?:\/\//i.test(input) || /\s/.test(input)) return null;
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) return null;
    const keys = [...url.searchParams.keys()];
    if (keys.some(key => sensitive.test(key))) return null;
    const isX = xHosts.has(url.hostname);
    for (const key of keys) if (tracking.test(key) || (isX && /^(s|t)$/i.test(key))) url.searchParams.delete(key);
    url.hash = '';
    const status = isX && /^\/(?:[a-z0-9_]+\/status|i\/web\/status|i\/status)\/(\d+)(?:\/|$)/i.exec(url.pathname);
    const article = isX && /^\/(?:[a-z0-9_]+|i)\/article\/(\d+)(?:\/|$)/i.exec(url.pathname);
    return { url: url.href, key: status ? 'x:status:' + status[1] : article ? 'x:article:' + article[1] : url.href,
      title: status ? 'X · ' + status[1] : article ? 'X · ' + article[1] : url.hostname };
  } catch { return null; }
}

export function parseWebClip(value: unknown): WebClip {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_WEB_CLIP');
  const item = value as Record<string, unknown>, address = source(item.url);
  if (!address || (item.kind !== 'link' && item.kind !== 'excerpt' && item.kind !== 'text')) throw new Error('INVALID_WEB_CLIP');
  const line = (input: unknown, limit: number) => typeof input === 'string'
    ? input.replace(controls, '').replace(/\s+/g, ' ').trim().slice(0, limit) || undefined : undefined;
  if (typeof item.text === 'string' && item.text.length > WEB_CLIP_TEXT_LIMIT) throw new Error('WEB_CLIP_TOO_LARGE');
  const raw = typeof item.text === 'string' ? item.text : '';
  const text = cleanText(raw).trim();
  const images: WebClipImage[] = [], seen = new Set<string>();
  if (item.kind !== 'link' && Array.isArray(item.images)) for (const entry of item.images.slice(0, IMAGE_LIMIT)) {
    if (!entry || typeof entry !== 'object' || !Number.isInteger(entry.at) || entry.at < 0 || entry.at > raw.length) continue;
    const url = webClipImageUrl(entry.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    images.push({ url, alt: line(entry.alt, 160) ?? '', at: Math.min(text.length, cleanText(raw.slice(0, entry.at)).trimStart().length) });
  }
  images.sort((a, b) => a.at - b.at);
  const date = line(item.publishedAt, 48);
  return { url: address.url, title: line(item.title, 160) ?? address.title, kind: (text || images.length) && item.kind !== 'link' ? item.kind : 'link',
    ...(text && item.kind !== 'link' ? { text } : {}), ...(images.length ? { images } : {}), author: line(item.author, 160),
    publishedAt: date && /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?$/.test(date) && Number.isFinite(Date.parse(date)) ? date : undefined };
}

export function webClipKey(url: string): string { return source(url)!.key; }

export function webClipFromClipboard(value: string): WebClip {
  const text = value.trim();
  if (text.length > WEB_CLIP_TEXT_LIMIT * 6 + 24 * 1024) throw new Error('WEB_CLIP_TOO_LARGE');
  return text.startsWith(WEB_CLIP_PREFIX)
    ? parseWebClip(JSON.parse(text.slice(WEB_CLIP_PREFIX.length)))
    : parseWebClip({ url: text, kind: 'link' });
}

export function webClipFromShare(payloads: readonly { shareType: string; value: string }[]): WebClip | null {
  // Don't silently import only part of a mixed share.
  if (!payloads.length || payloads.some(item => item.shareType !== 'url' && item.shareType !== 'text')) return null;
  const values = payloads.map(item => item.value.trim());
  if (values.reduce((size, value) => size + value.length, 0) > WEB_CLIP_TEXT_LIMIT) return null;
  const direct = payloads.filter(item => item.shareType === 'url').map(item => source(item.value));
  if (direct.some(item => !item)) return null;
  // Safari's existing envelope is flattened to title, URL, then optional selection.
  const lines = values.length === 1 ? values[0]!.split(/\r?\n[\t ]*\r?\n/) : [];
  const safari = lines.length > 1 && !!source(lines[1]) && !source(lines[0]) && !/https?:\/\//i.test(lines[0]!);
  const urlInText = /https?:\/\/[^\s<>"\u3000]+/gi;
  const embeddedSource = (url: string) => source(url.replace(/[),.;!?，。！？]+$/, ''));
  const candidates = safari ? [source(lines[1])] : direct.length ? direct : values.flatMap(value =>
    source(value) ? [source(value)] : [...value.matchAll(urlInText)].map(match => embeddedSource(match[0])));
  const address = candidates[0];
  if (!address || candidates.some(item => item?.key !== address.key)) return null;
  const title = safari ? lines[0] : undefined;
  const text = safari ? lines.slice(2).join('\n\n').trim()
    : values.filter((_, index) => payloads[index]?.shareType === 'text').join('\n\n')
      .replace(urlInText, match => source(match)?.key === address.key || embeddedSource(match)?.key === address.key ? '' : match).trim();
  return parseWebClip({ url: address.url, title, text, kind: text ? 'excerpt' : 'link' });
}

/** Website text is not Markdown syntax, HTML, or an embed. */
function literal(text: string): string {
  return text.replace(/[\\*_{}\[\]()<>#+.!|~=>\x60-]/g, '\\$&').replace(/^[ \t]+/gm, '');
}

export function clipKind(metadata: Record<string, unknown>): WebClipKind {
  return metadata.clip_kind === 'text' || metadata.clip_kind === 'excerpt' ? metadata.clip_kind : 'link';
}

export function webClipReference(frontmatter: string): { url: string; kind: WebClipKind } | null {
  try {
    const meta = parseMetadata(frontmatter);
    const address = typeof meta.clip_kind === 'string' ? source(meta.source_url) : null;
    return address ? { url: address.url, kind: clipKind(meta) } : null;
  } catch { return null; }
}

export function inboxEntry(path: string, meta: Record<string, unknown>, modifiedAt: number) {
  const web = source(meta.source_url), explicit = ['text', 'excerpt', 'link'].includes(String(meta.clip_kind));
  if (!(web && explicit) && !path.startsWith(WEB_CLIP_INBOX)) return null;
  if (!web && new RegExp(`^${LEGACY_INBOX_ROOT}\\d{4}-\\d{2}-\\d{2}-.*-[\\w-]{8}\\.md$`, 'i').test(path)) return null;
  const savedAt = typeof meta.captured_at === 'string' ? Date.parse(meta.captured_at) : NaN;
  return { timestamp: Number.isFinite(savedAt) ? savedAt : modifiedAt, domain: web ? new URL(web.url).hostname : '', kind: web && explicit ? clipKind(meta) : undefined };
}

export function webClipDocument(clip: WebClip, id: string, previous = '', now = new Date()): string {
  const parts = splitMarkdown(previous), prior = parseMetadata(parts.frontmatter);
  const text = clip.text ?? '', ids = new Set(imageIds(prior));
  const images = clip.images?.filter(image => {
    const imageKey = imageId(image.url);
    if (ids.has(imageKey) || ids.size >= IMAGE_LIMIT) return false;
    ids.add(imageKey); return true;
  }) ?? [];
  const priorKind = clipKind(prior), upgraded = !previous || webClipRank[clip.kind] > webClipRank[priorKind];
  if (!upgraded && !images.length) return previous;
  const imageMarkdown = (image: WebClipImage) => '![' + literal(image.alt) + '](<' + image.url.replace(/[<>]/g, char => encodeURIComponent(char)) + '>)';
  const renderClip = () => {
    let offset = 0;
    const blocks: string[] = [];
    for (const image of images) {
      const segment = literal(text.slice(offset, image.at)).trim();
      if (segment) blocks.push(segment);
      blocks.push(imageMarkdown(image)); offset = image.at;
    }
    const tail = literal(text.slice(offset)).trimEnd();
    if (tail.trim()) blocks.push(images.length ? tail.trimStart() : tail);
    return blocks.join('\n\n');
  };
  let body = parts.body;
  const append = (addition: string) => { if (addition) body += '\n\n' + addition + '\n'; };
  if (upgraded) append(renderClip());
  else {
    // Only insert in place if the exact captured text still occurs as a full,
    // unique block. Otherwise add just the new figures, never replace edits.
    const old = literal(text);
    const start = old ? body.indexOf(old) : -1, end = start + old.length;
    if (start >= 0 && start === body.lastIndexOf(old) && (!start || body.slice(0, start).endsWith('\n\n'))
      && (end === body.length || body.slice(end).startsWith('\n\n') || body.slice(end) === '\n')) {
      body = body.slice(0, start) + renderClip() + body.slice(end);
    } else append(images.map(imageMarkdown).join('\n\n'));
  }
  const inferredTitle = source(prior.source_url)?.title;
  return patchMarkdown(previous, { type: prior.type ?? 'source', card_id: prior.card_id ?? id,
    title: prior.title && prior.title !== inferredTitle ? prior.title : clip.title,
    source_url: prior.source_url ?? clip.url, clip_kind: upgraded ? clip.kind : priorKind,
    ...(ids.size ? { clip_images: [...ids] } : {}),
    captured_at: prior.captured_at ?? now.toISOString(),
    ...(clip.author && !prior.author ? { author: clip.author } : {}),
    ...(clip.publishedAt && !prior.published_at ? { published_at: clip.publishedAt } : {}),
  }, body);
}
