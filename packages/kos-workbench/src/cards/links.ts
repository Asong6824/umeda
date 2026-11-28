import type { VaultSummary } from '@cindy/device-link';
import { displayTitle, resolveReference, splitMarkdown } from '../documents';

/** Wikilinks are the one link syntax: Obsidian reads them, and Agents write them as plain text. */
const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;
export interface LinkMention { reference: string; label?: string; index: number }

export function extractLinks(text: string): LinkMention[] {
  const body = splitMarkdown(text).body.replace(/```[\s\S]*?```/g, block => ' '.repeat(block.length)), links: LinkMention[] = [];
  for (const match of body.matchAll(WIKILINK)) {
    if (match[1]) continue;
    const [reference, label] = match[2].split('|');
    links.push({ reference: reference.trim(), ...(label?.trim() ? { label: label.trim() } : {}), index: match.index! });
  }
  return links;
}
/** The text inserted for an `@` mention: a vault-relative wikilink that survives renames of the title. */
export function mentionLink(file: VaultSummary) {
  return `[[${file.path.replace(/\.md$/i, '')}|${displayTitle(file).replace(/[\]|\n]/g, ' ')}]]`;
}
/** Search term that every link to this file must contain, used to narrow candidates before parsing. */
export function linkSearchTerm(file: VaultSummary) { return file.path.split('/').at(-1)!.replace(/\.md$/i, ''); }

export interface Backlink { file: VaultSummary; snippet: string }
/** Exact backlinks among already-read candidates: a link counts only if it resolves to the target. */
export function backlinksFrom(target: VaultSummary, candidates: Array<{ file: VaultSummary; text: string }>, files: VaultSummary[]): Backlink[] {
  const result: Backlink[] = [];
  for (const { file, text } of candidates) {
    if (file.path === target.path || file.deleted) continue;
    const link = extractLinks(text).find(item => resolveReference(item.reference, file.path, files)?.path === target.path);
    if (!link) continue;
    const body = splitMarkdown(text).body, start = Math.max(0, link.index - 60);
    result.push({ file, snippet: body.slice(start, link.index + 120).replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\s+/g, ' ').trim() });
  }
  return result;
}
/** Display text for wikilinks inside rendered previews: the label, or the last path segment. */
export function wikilinkLabel(reference: string, label?: string) { return label ?? reference.split('/').at(-1)!.split('#')[0]; }
