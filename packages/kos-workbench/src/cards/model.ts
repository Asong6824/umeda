import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import type { VaultSummary } from '@cindy/device-link';
import { isVaultPath } from '@cindy/device-link';
import { displayTitle, parseMetadata, splitMarkdown } from '../documents';
import { isSystemPath } from '../library/paths';
import { inboxEntry } from '../library/webClip';

export interface CardRef { id: string; path: string }
export interface Card { ref: CardRef; file: VaultSummary; title: string; kind: 'note' | 'excerpt' | 'material'; tags: string[]; ai: boolean; inbox: ReturnType<typeof inboxEntry> }
export const CARD_KIND_LABEL = { note: 'noteCard', excerpt: 'excerptCard', material: 'materialCard' } as const;
export interface Placement {
  id: string; kind: 'card' | 'text' | 'section'; x: number; y: number; width: number; height: number;
  card?: CardRef; text?: string; folded?: boolean; previewPage?: number; aiRequest?: string;
  /** JSON Canvas fields Umeda does not edit (color, background…), written back unchanged. */
  extra?: Record<string, unknown>;
}
export interface BoardLink { id: string; from: string; to: string; label?: string; extra?: Record<string, unknown> }
/** Canvas content Umeda cannot show (link nodes, edges to them, future keys). Preserved on save. */
export interface CanvasPassthrough { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[]; rest: Record<string, unknown> }
export interface Whiteboard { version: 1; items: Placement[]; links: BoardLink[]; canvas?: CanvasPassthrough }
export function metadataOf(file: VaultSummary): Record<string, unknown> {
  try { return parseMetadata(file.frontmatter); } catch { return {}; }
}
export const isCanvasPath = (path: string) => /\.canvas$/i.test(path);
/** New boards are JSON Canvas files; earlier `type: whiteboard` Markdown boards stay readable and editable. */
export function isWhiteboard(file: VaultSummary) { return isCanvasPath(file.path) || metadataOf(file).type === 'whiteboard'; }
export function cardRef(file: VaultSummary): CardRef {
  const id = metadataOf(file).card_id;
  return { id: typeof id === 'string' && id ? `card:${id}` : file.documentId ? `document:${file.documentId}` : `path:${file.path}`, path: file.path };
}
export function resolveCard(ref: CardRef, files: VaultSummary[]): VaultSummary | undefined {
  const live = files.filter(file => !file.deleted);
  // A reused path must never substitute another document for an identified card.
  if (!ref.id.startsWith('path:')) return live.find(file => cardRef(file).id === ref.id);
  const aliases = live.filter(file => file.path === ref.path || file.aliases?.includes(ref.path));
  return aliases.length === 1 ? aliases[0] : undefined;
}
export function cardsFromFiles(files: VaultSummary[]): Card[] {
  return files.filter(file => !file.deleted && !isSystemPath(file.path) && !isWhiteboard(file))
    .filter(file => !['goal', 'project', 'task', 'dashboard', 'daily_plan'].includes(String(metadataOf(file).type)))
    .map(file => {
      const meta = metadataOf(file);
      const inbox = inboxEntry(file.path, meta, file.modifiedAt);
      return { ref: cardRef(file), file, title: displayTitle(file), inbox,
        kind: meta.card_kind === 'resource-note' ? 'note' : meta.card_kind === 'excerpt' || meta.type === 'extract' ? 'excerpt' : /\.(md|txt)$/i.test(file.path) && meta.type !== 'source' && !inbox ? 'note' : 'material',
        tags: Array.isArray(meta.tags) ? meta.tags.filter((tag): tag is string => typeof tag === 'string') : [],
        ai: meta.card_kind !== 'resource-note' && (['ai', 'mixed'].includes(String(meta.generated_by ?? meta.extracted_by)) || meta.claim_status === 'agent_claim'),
      };
    });
}
/**
 * Display hint from indexed metadata only, so lists can mark AI cards without reading bodies.
 * The reader and review queue still decide with `needsReview` on the full text.
 */
export function reviewPendingHint(file: VaultSummary): boolean {
  const meta = metadataOf(file);
  if (meta.card_kind === 'resource-note') return false;
  const ai = ['ai', 'mixed'].includes(String(meta.generated_by ?? meta.extracted_by)) || meta.claim_status === 'agent_claim';
  return ai && (meta.kos_review_pending === true || typeof meta.kos_reviewed_hash !== 'string');
}
export const isConflictCopy = (file: VaultSummary) => file.path.includes('.sync-conflict-');
/** Content-only digest: moving a card or changing tags never invalidates its review. */
export function contentDigest(text: string) { return bytesToHex(sha256(new TextEncoder().encode(splitMarkdown(text).body))); }
export function needsReview(text: string): boolean {
  const meta = parseMetadata(splitMarkdown(text).frontmatter);
  // AI breakdown inside a resource note describes the source, not the owner's conclusion.
  if (meta.card_kind === 'resource-note') return false;
  const ai = ['ai', 'mixed'].includes(String(meta.generated_by ?? meta.extracted_by)) || meta.claim_status === 'agent_claim';
  return ai && meta.kos_reviewed_hash !== contentDigest(text);
}
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const pick = (source: Record<string, unknown>, known: string[]) => Object.fromEntries(Object.entries(source).filter(([key]) => !known.includes(key)));
const NODE_KEYS = ['id', 'type', 'x', 'y', 'width', 'height', 'text', 'file', 'label', 'umeda'];
const EDGE_KEYS = ['id', 'fromNode', 'toNode', 'label'];

/** JSON Canvas 1.0 (https://jsoncanvas.org). Text → text, group → section, file → card. */
export function parseCanvas(text: string): Whiteboard {
  let raw: unknown;
  try { raw = JSON.parse(text.trim() ? text : '{}'); } catch { throw new Error('INVALID_WHITEBOARD'); }
  if (!object(raw) || (raw.nodes !== undefined && !Array.isArray(raw.nodes)) || (raw.edges !== undefined && !Array.isArray(raw.edges))) throw new Error('INVALID_WHITEBOARD');
  const items: Placement[] = [], links: BoardLink[] = [], canvas: CanvasPassthrough = { nodes: [], edges: [], rest: pick(raw, ['nodes', 'edges']) };
  const ids = new Set<string>();
  for (const node of (raw.nodes ?? []) as unknown[]) {
    if (!object(node) || typeof node.id !== 'string' || !node.id || ids.has(node.id)) throw new Error('INVALID_WHITEBOARD');
    ids.add(node.id);
    const geometry = [node.x, node.y, node.width, node.height];
    if (!geometry.every(value => typeof value === 'number' && Number.isFinite(value)) || (node.width as number) <= 0 || (node.height as number) <= 0) throw new Error('INVALID_WHITEBOARD');
    const base = { id: node.id, x: node.x as number, y: node.y as number, width: node.width as number, height: node.height as number, ...(Object.keys(pick(node, NODE_KEYS)).length ? { extra: pick(node, NODE_KEYS) } : {}) };
    const umeda = object(node.umeda) ? node.umeda : {};
    if (node.type === 'text' && typeof (node.text ?? '') === 'string') items.push({ ...base, kind: 'text', text: (node.text as string | undefined) ?? '' });
    else if (node.type === 'group') items.push({ ...base, kind: 'section', text: typeof node.label === 'string' ? node.label : '' });
    else if (node.type === 'file' && isVaultPath(node.file)) {
      const ref = object(umeda.card) && typeof umeda.card.id === 'string' && isVaultPath(umeda.card.path) ? { id: umeda.card.id, path: node.file as string } : { id: `path:${node.file as string}`, path: node.file as string };
      const page = umeda.previewPage;
      items.push({ ...base, kind: 'card', card: ref,
        ...(umeda.folded === true ? { folded: true } : {}),
        ...(Number.isSafeInteger(page) && (page as number) > 0 ? { previewPage: page as number } : {}),
        ...(typeof umeda.aiRequest === 'string' ? { aiRequest: umeda.aiRequest } : {}) });
    } else canvas.nodes.push(node);
  }
  const shown = new Set(items.map(item => item.id)), edgeIds = new Set<string>();
  for (const edge of (raw.edges ?? []) as unknown[]) {
    if (!object(edge) || typeof edge.id !== 'string' || !edge.id || edgeIds.has(edge.id) || typeof edge.fromNode !== 'string' || typeof edge.toNode !== 'string') throw new Error('INVALID_WHITEBOARD');
    edgeIds.add(edge.id);
    if (shown.has(edge.fromNode) && shown.has(edge.toNode) && (edge.label === undefined || typeof edge.label === 'string'))
      links.push({ id: edge.id, from: edge.fromNode, to: edge.toNode, ...(typeof edge.label === 'string' ? { label: edge.label } : {}), ...(Object.keys(pick(edge, EDGE_KEYS)).length ? { extra: pick(edge, EDGE_KEYS) } : {}) });
    else canvas.edges.push(edge);
  }
  return { version: 1, items, links, canvas };
}
export function serializeCanvas(board: Whiteboard): string {
  const nodes: Record<string, unknown>[] = board.items.map(item => {
    const base = { ...item.extra, id: item.id, x: Math.round(item.x), y: Math.round(item.y), width: Math.round(item.width), height: Math.round(item.height) };
    if (item.kind === 'text') return { ...base, type: 'text', text: item.text ?? '' };
    if (item.kind === 'section') return { ...base, type: 'group', label: item.text ?? '' };
    const umeda = { ...(item.card && !item.card.id.startsWith('path:') ? { card: item.card } : {}), ...(item.folded ? { folded: true } : {}),
      ...(item.previewPage ? { previewPage: item.previewPage } : {}), ...(item.aiRequest ? { aiRequest: item.aiRequest } : {}) };
    return { ...base, type: 'file', file: item.card!.path, ...(Object.keys(umeda).length ? { umeda } : {}) };
  });
  const present = new Set([...nodes, ...(board.canvas?.nodes ?? [])].map(node => node.id));
  const edges: Record<string, unknown>[] = [
    ...board.links.map(link => ({ ...link.extra, id: link.id, fromNode: link.from, toNode: link.to, ...(link.extra && 'toEnd' in link.extra ? {} : { toEnd: 'arrow' }), ...(link.label ? { label: link.label } : {}) })),
    // A passthrough edge whose endpoint was removed on this board would dangle; drop only those.
    ...(board.canvas?.edges ?? []).filter(edge => present.has(edge.fromNode) && present.has(edge.toNode)),
  ];
  return `${JSON.stringify({ ...board.canvas?.rest, nodes: [...nodes, ...(board.canvas?.nodes ?? [])], edges }, null, '\t')}\n`;
}
export function readBoardText(path: string, text: string): Whiteboard { return isCanvasPath(path) ? parseCanvas(text) : parseWhiteboard(text); }

export function parseWhiteboard(text: string): Whiteboard {
  const value = JSON.parse(splitMarkdown(text).body) as Whiteboard;
  if (value.version !== 1 || !Array.isArray(value.items) || !Array.isArray(value.links)) throw new Error('INVALID_WHITEBOARD');
  const ids = new Set<string>();
  for (const item of value.items) {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) || !['card', 'text', 'section'].includes(item.kind)
      || ![item.x, item.y, item.width, item.height].every(Number.isFinite) || item.width < 80 || item.height < 40
      || (item.previewPage !== undefined && (!Number.isSafeInteger(item.previewPage) || item.previewPage < 1))
      || (item.aiRequest !== undefined && typeof item.aiRequest !== 'string')
      || (item.text !== undefined && typeof item.text !== 'string')
      || (item.kind === 'card' && (!item.card || typeof item.card.id !== 'string' || !isVaultPath(item.card.path)))) throw new Error('INVALID_WHITEBOARD');
    ids.add(item.id);
  }
  const edges = new Set<string>();
  for (const link of value.links) {
    if (!link || typeof link.id !== 'string' || edges.has(link.id) || !ids.has(link.from) || !ids.has(link.to)
      || (link.label !== undefined && typeof link.label !== 'string')) throw new Error('INVALID_WHITEBOARD');
    edges.add(link.id);
  }
  return value;
}
