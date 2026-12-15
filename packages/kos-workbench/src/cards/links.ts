import type { VaultSummary } from '@cindy/device-link';
import { displayTitle, parseWikilinkTarget, resolveReference, splitMarkdown } from '../documents';
import { readBoardText, resolveCard } from './model';

/** Wikilinks are the one link syntax: Obsidian reads them, and Agents write them as plain text. */
const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;

export interface LinkMention {
  reference: string;
  path: string;
  subpath?: string;
  heading?: string;
  blockId?: string;
  label?: string;
  index: number;
  length: number;
  embed: boolean;
  inFrontmatter: boolean;
}

export interface ExtractLinksOptions {
  includeEmbeds?: boolean;
  includeFrontmatter?: boolean;
}

/** Replace fenced code blocks and inline code with equal-length spaces so character offsets stay exact. */
function maskCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, block => ' '.repeat(block.length))
    .replace(/`[^`\n]+`/g, span => ' '.repeat(span.length));
}

export function extractLinks(text: string, options: ExtractLinksOptions = {}): LinkMention[] {
  const includeEmbeds = options.includeEmbeds ?? false;
  const includeFrontmatter = options.includeFrontmatter ?? false;
  const { frontmatter, body } = splitMarkdown(text);
  const links: LinkMention[] = [];

  if (includeFrontmatter && frontmatter) {
    for (const match of frontmatter.matchAll(WIKILINK)) {
      const embed = Boolean(match[1]);
      if (embed && !includeEmbeds) continue;
      const parsed = parseWikilinkTarget(match[2]);
      if (!parsed.path && !parsed.subpath) continue;
      links.push({
        reference: parsed.subpath ? `${parsed.path}#${parsed.subpath}` : parsed.path,
        path: parsed.path,
        ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
        ...(parsed.heading ? { heading: parsed.heading } : {}),
        ...(parsed.blockId ? { blockId: parsed.blockId } : {}),
        ...(parsed.alias ? { label: parsed.alias } : {}),
        index: match.index!,
        length: match[0].length,
        embed,
        inFrontmatter: true,
      });
    }
  }

  const maskedBody = maskCode(body);
  for (const match of maskedBody.matchAll(WIKILINK)) {
    const embed = Boolean(match[1]);
    if (embed && !includeEmbeds) continue;
    const parsed = parseWikilinkTarget(match[2]);
    if (!parsed.path && !parsed.subpath) continue;
    links.push({
      reference: parsed.subpath ? `${parsed.path}#${parsed.subpath}` : parsed.path,
      path: parsed.path,
      ...(parsed.subpath ? { subpath: parsed.subpath } : {}),
      ...(parsed.heading ? { heading: parsed.heading } : {}),
      ...(parsed.blockId ? { blockId: parsed.blockId } : {}),
      ...(parsed.alias ? { label: parsed.alias } : {}),
      index: match.index!,
      length: match[0].length,
      embed,
      inFrontmatter: false,
    });
  }
  return links;
}

/** The text inserted for an `@` or `[[` mention: a vault-relative wikilink that survives title edits. */
export function mentionLink(file: VaultSummary, alias?: string) {
  const target = file.path.replace(/\.md$/i, '');
  const label = (alias ?? displayTitle(file)).replace(/[\]|\n]/g, ' ').trim();
  return `[[${target}|${label || target.split('/').at(-1) || target}]]`;
}

/** Primary search term (leaf filename) used to narrow candidates before parsing. */
export function linkSearchTerm(file: VaultSummary) {
  return file.path.split('/').at(-1)!.replace(/\.md$/i, '');
}

/** All candidate search terms for a target file (current name, historical aliases, and display title). */
export function linkSearchTerms(file: VaultSummary): string[] {
  const terms = new Set<string>();
  const add = (value?: string) => {
    const cleaned = value?.trim();
    if (cleaned && cleaned.length >= 2) terms.add(cleaned);
  };
  add(linkSearchTerm(file));
  for (const alias of file.aliases ?? []) add(alias.split('/').at(-1)?.replace(/\.md$/i, ''));
  add(displayTitle(file));
  return [...terms];
}

export interface Backlink { file: VaultSummary; snippet: string }

export interface BacklinkOccurrence {
  snippet: string;
  matchText: string;
  inFrontmatter: boolean;
  embed: boolean;
  subpath?: string;
  line: number;
}

export interface BacklinkGroup {
  file: VaultSummary;
  occurrences: BacklinkOccurrence[];
  snippet: string;
}

function cleanSnippet(raw: string): string {
  return raw
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/!?\[\[([^\]]+)\]\]/g, (_, ref: string) => wikilinkLabel(ref))
    .replace(/\s+/g, ' ')
    .trim();
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/** Grouped exact backlinks with every occurrence inside each linking document. */
export function backlinkGroupsFrom(
  target: VaultSummary,
  candidates: Array<{ file: VaultSummary; text: string }>,
  files: VaultSummary[],
): BacklinkGroup[] {
  const result: BacklinkGroup[] = [];
  for (const { file, text } of candidates) {
    if (file.path === target.path || file.deleted) continue;
    const { frontmatter, body } = splitMarkdown(text);
    const matches = extractLinks(text, { includeEmbeds: true, includeFrontmatter: true })
      .filter(item => resolveReference(item.reference, file.path, files)?.path === target.path);
    if (!matches.length) continue;

    const occurrences: BacklinkOccurrence[] = matches.map(link => {
      const source = link.inFrontmatter ? frontmatter : body;
      const start = Math.max(0, link.index - 56);
      const end = Math.min(source.length, link.index + link.length + 112);
      return {
        snippet: cleanSnippet(source.slice(start, end)),
        matchText: wikilinkLabel(link.reference, link.label),
        inFrontmatter: link.inFrontmatter,
        embed: link.embed,
        ...(link.subpath ? { subpath: link.subpath } : {}),
        line: lineNumberAt(source, link.index),
      };
    });
    result.push({ file, occurrences, snippet: occurrences[0].snippet });
  }
  return result;
}

/** Backward-compatible flat backlinks helper. */
export function backlinksFrom(
  target: VaultSummary,
  candidates: Array<{ file: VaultSummary; text: string }>,
  files: VaultSummary[],
): Backlink[] {
  return backlinkGroupsFrom(target, candidates, files).map(({ file, snippet }) => ({ file, snippet }));
}

export interface UnlinkedMention {
  file: VaultSummary;
  term: string;
  docStart: number;
  docEnd: number;
  line: number;
  snippet: string;
}

function maskNonMentionRegions(body: string): string {
  return maskCode(body)
    .replace(/<!--[\s\S]*?-->/g, block => ' '.repeat(block.length))
    .replace(/!?\[\[[^\]\n]+?\]\]/g, link => ' '.repeat(link.length))
    .replace(/!?\[[^\]\n]*\]\([^)\n]+\)/g, link => ' '.repeat(link.length))
    .replace(/https?:\/\/[^\s<>()]+/gi, url => ' '.repeat(url.length));
}

const ASCII_WORD = /^[A-Za-z0-9_-]+$/;
const WORD_CHAR = /[A-Za-z0-9_]/;

function isWordBoundary(text: string, start: number, end: number, term: string): boolean {
  if (!ASCII_WORD.test(term)) return true;
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return (!before || !WORD_CHAR.test(before)) && (!after || !WORD_CHAR.test(after));
}

function mentionTermsFor(target: VaultSummary): string[] {
  const candidates = [displayTitle(target).trim(), linkSearchTerm(target).trim()];
  const unique = new Map<string, string>();
  for (const raw of candidates) {
    if (!raw) continue;
    // Skip auto-generated random card IDs (e.g. cuid/uuid-like) as plain prose mentions unless it is also the title.
    if (raw === linkSearchTerm(target) && raw !== displayTitle(target) && /^[a-z0-9-]{16,}$/i.test(raw) && !raw.includes(' ')) continue;
    if ([...raw].length < 2) continue;
    const key = raw.toLocaleLowerCase();
    if (!unique.has(key)) unique.set(key, raw);
  }
  return [...unique.values()].sort((a, b) => b.length - a.length);
}

/** Find plain-text mentions of a card's title that are not yet wikilinks. */
export function findUnlinkedMentions(
  target: VaultSummary,
  candidates: Array<{ file: VaultSummary; text: string }>,
  maxPerFile = 8,
): UnlinkedMention[] {
  const terms = mentionTermsFor(target);
  if (!terms.length) return [];
  const loweredTerms = terms.map(term => term.toLocaleLowerCase());
  const out: UnlinkedMention[] = [];

  for (const { file, text } of candidates) {
    if (file.path === target.path || file.deleted || !/\.md$/i.test(file.path)) continue;
    const { body } = splitMarkdown(text);
    const bodyOffset = text.length - body.length;
    const masked = maskNonMentionRegions(body);
    const loweredBody = masked.toLocaleLowerCase();
    const occupied: Array<[number, number]> = [];
    let count = 0;

    for (let tIdx = 0; tIdx < terms.length && count < maxPerFile; tIdx++) {
      const term = terms[tIdx];
      const needle = loweredTerms[tIdx];
      let from = 0;
      while (count < maxPerFile) {
        const at = loweredBody.indexOf(needle, from);
        if (at < 0) break;
        const end = at + term.length;
        from = end;
        if (!isWordBoundary(masked, at, end, term)) continue;
        if (occupied.some(([s, e]) => at < e && end > s)) continue;
        occupied.push([at, end]);
        const actual = body.slice(at, end);
        const snippetStart = Math.max(0, at - 48);
        const snippetEnd = Math.min(body.length, end + 96);
        out.push({
          file,
          term: actual,
          docStart: bodyOffset + at,
          docEnd: bodyOffset + end,
          line: lineNumberAt(body, at),
          snippet: cleanSnippet(body.slice(snippetStart, snippetEnd)),
        });
        count++;
      }
    }
  }
  return out;
}

/** Replace one verified plain-text mention with a wikilink, preserving the original surface text as alias. */
export function replaceMentionWithWikilink(
  text: string,
  docStart: number,
  docEnd: number,
  expectedTerm: string,
  target: VaultSummary,
): string {
  if (docStart < 0 || docEnd <= docStart || docEnd > text.length) throw new Error('MENTION_RANGE_CHANGED');
  const slice = text.slice(docStart, docEnd);
  if (slice !== expectedTerm) throw new Error('MENTION_RANGE_CHANGED');
  return `${text.slice(0, docStart)}${mentionLink(target, slice)}${text.slice(docEnd)}`;
}

export interface ResolvedOutgoingLink {
  file: VaultSummary;
  count: number;
  embed: boolean;
  subpath?: string;
}

export interface UnresolvedOutgoingLink {
  reference: string;
  label: string;
  count: number;
}

export interface OutgoingLinksResult {
  resolved: ResolvedOutgoingLink[];
  unresolved: UnresolvedOutgoingLink[];
}

export function extractOutgoingLinks(sourceFile: VaultSummary, text: string, files: VaultSummary[]): OutgoingLinksResult {
  const mentions = extractLinks(text, { includeEmbeds: true, includeFrontmatter: true });
  const resolvedMap = new Map<string, ResolvedOutgoingLink>();
  const unresolvedMap = new Map<string, UnresolvedOutgoingLink>();

  for (const mention of mentions) {
    const target = resolveReference(mention.reference, sourceFile.path, files);
    if (target) {
      if (target.path === sourceFile.path && !mention.subpath) continue;
      const prev = resolvedMap.get(target.path);
      if (prev) prev.count += 1;
      else resolvedMap.set(target.path, { file: target, count: 1, embed: mention.embed, ...(mention.subpath ? { subpath: mention.subpath } : {}) });
    } else if (mention.path) {
      const label = wikilinkLabel(mention.reference, mention.label);
      const key = label.toLocaleLowerCase();
      const prev = unresolvedMap.get(key);
      if (prev) prev.count += 1;
      else unresolvedMap.set(key, { reference: mention.path, label, count: 1 });
    }
  }

  return {
    resolved: [...resolvedMap.values()],
    unresolved: [...unresolvedMap.values()],
  };
}

export interface BoardGraphEdge {
  source: string;
  target: string;
  kind: 'board-contains' | 'board-link';
  label?: string;
}

/** Extract graph edges from a JSON Canvas or legacy Markdown whiteboard. */
export function extractBoardEdges(boardFile: VaultSummary, text: string, files: VaultSummary[]): BoardGraphEdge[] {
  try {
    const board = readBoardText(boardFile.path, text);
    const edges: BoardGraphEdge[] = [];
    const seen = new Set<string>();
    const itemTarget = new Map<string, string>();
    const push = (edge: BoardGraphEdge) => {
      if (edge.source === edge.target) return;
      const key = `${edge.kind}:${edge.source}->${edge.target}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push(edge);
    };

    for (const item of board.items) {
      if (item.kind !== 'card' || !item.card) continue;
      const resolved = resolveCard(item.card, files);
      if (!resolved) continue;
      itemTarget.set(item.id, resolved.path);
      push({ source: boardFile.path, target: resolved.path, kind: 'board-contains' });
    }
    for (const link of board.links) {
      const from = itemTarget.get(link.from);
      const to = itemTarget.get(link.to);
      if (from && to) push({ source: from, target: to, kind: 'board-link', ...(link.label ? { label: link.label } : {}) });
    }
    return edges;
  } catch {
    return [];
  }
}

/** Display text for wikilinks inside rendered previews: the label, or the last path segment. */
export function wikilinkLabel(reference: string, label?: string) {
  if (label?.trim()) return label.trim();
  const parsed = parseWikilinkTarget(reference);
  const leaf = (parsed.path || parsed.subpath || reference).split('/').at(-1)!.replace(/\.md$/i, '');
  if (parsed.heading && parsed.path) return `${leaf} › ${parsed.heading}`;
  return leaf || reference;
}
