import { createHash, randomUUID } from 'node:crypto';
import { isVaultId, isVaultPath, VAULT_FILE_MAX_BYTES, type VaultSummary } from '@umeda/device-link';
import type { KnowledgeCardSourceInput, KnowledgeRequest } from '@umeda/mcps';
import type { LibraryService } from '@umeda/kos-workbench/library/service';
import { InvalidCardMetadataError, stampAgentCard } from '@umeda/kos-workbench/cards/provenance';
import {
  cardRef,
  cardsFromFiles,
  isCanvasPath,
  isConflictCopy,
  isWhiteboard,
  metadataOf,
  parseCanvas,
  readBoardText,
  resolveCard,
  serializeCanvas,
  type BoardLink,
  type Placement,
  type Whiteboard,
} from '@umeda/kos-workbench/cards/model';
import { collectHighlights } from '@umeda/kos-workbench/cards/highlights';
import { findResourceNote, parseResourceEntries } from '@umeda/kos-workbench/cards/resourceNote';
import { restoreReaderContext } from '@umeda/kos-workbench/reader/identity';
import { displayTitle, parseMetadata, patchMarkdown, splitMarkdown } from '@umeda/kos-workbench/documents';
import {
  WHITEBOARDS_ROOT,
  cardPathForId,
  isLegacyNumberedPath,
  isNestedCardPath,
  isNestedMaterialPath,
  isSystemPath,
  normalizedBoardName,
} from '@umeda/kos-workbench/library/paths';
import { uniqueId } from '@umeda/kos-workbench/library/ports';

class KnowledgeServiceError extends Error {}
const textPath = (relative: string) => /\.(?:md|markdown|txt)$/i.test(relative);
const validHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validCardId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const hashText = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

const RECENT_BOARD_WRITE_WINDOW_MS = 30_000;
const MAX_RECENT_BOARD_WRITES = 64;
const boardLocks = new Map<string, Promise<unknown>>();
const recentBoardWrites = new Map<string, { acceptedBases: Set<number>; writtenHash: string; at: number }>();
const knownBoardIdPaths = new Map<string, string>();
const knownBoardPathIds = new Map<string, string>();

function rememberBoardId(vaultId: string, boardId: string, boardPath: string) {
  knownBoardIdPaths.set(`${vaultId}\0${boardId}`, boardPath);
  knownBoardPathIds.set(`${vaultId}\0${boardPath}`, boardId);
}

function withBoardLock<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = boardLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  const tail = next.then(() => undefined, () => undefined).finally(() => {
    if (boardLocks.get(key) === tail) boardLocks.delete(key);
  });
  boardLocks.set(key, tail);
  return next;
}

function recordAgentBoardWrite(key: string, bases: number[], writtenHash: string) {
  const now = Date.now();
  const existing = recentBoardWrites.get(key);
  const acceptedBases = existing && now - existing.at <= RECENT_BOARD_WRITE_WINDOW_MS
    ? new Set([...existing.acceptedBases, ...bases])
    : new Set(bases);
  recentBoardWrites.delete(key);
  recentBoardWrites.set(key, { acceptedBases, writtenHash, at: now });
  while (recentBoardWrites.size > MAX_RECENT_BOARD_WRITES) {
    const oldest = recentBoardWrites.keys().next().value;
    if (oldest === undefined) break;
    recentBoardWrites.delete(oldest);
  }
}

function matchesRecentAgentBoardWrite(key: string, expectedRevision: number, currentHash: string): boolean {
  const record = recentBoardWrites.get(key);
  if (!record) return false;
  if (Date.now() - record.at > RECENT_BOARD_WRITE_WINDOW_MS) {
    recentBoardWrites.delete(key);
    return false;
  }
  return record.writtenHash === currentHash && record.acceptedBases.has(expectedRevision);
}

function checkPath(relative: string) {
  if (!isVaultPath(relative)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_PATH');
  if (isSystemPath(relative)) throw new KnowledgeServiceError('KNOWLEDGE_SYSTEM_PATH');
}

function refHandle(relativePath: string): string {
  return `ref:${hashText(relativePath).slice(0, 16)}`;
}

function documentHandle(file: VaultSummary): string {
  const meta = metadataOf(file);
  if (typeof meta.card_id === 'string' && meta.card_id.trim()) return meta.card_id.trim();
  if (file.documentId) return file.documentId;
  return refHandle(file.path);
}

function boardIdFromExcerpt(excerpt: string): string | undefined {
  const match = /"umeda"\s*:\s*\{\s*"board_id"\s*:\s*"([a-zA-Z0-9_-]{1,80})"/.exec(excerpt);
  return match?.[1];
}

function boardIdOf(vaultId: string, file: VaultSummary): string {
  const fromExcerpt = boardIdFromExcerpt(file.excerpt);
  if (fromExcerpt) {
    rememberBoardId(vaultId, fromExcerpt, file.path);
    return fromExcerpt;
  }
  return knownBoardPathIds.get(`${vaultId}\0${file.path}`) ?? file.documentId ?? refHandle(file.path);
}

function cardSummaryMeta(file: VaultSummary): { card_id?: string; tags?: string[] } {
  const meta = metadataOf(file);
  const id = typeof meta.card_id === 'string' && meta.card_id.trim() ? meta.card_id.trim() : undefined;
  const tags = Array.isArray(meta.tags)
    ? meta.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
    : [];
  return {
    ...(id ? { card_id: id } : {}),
    ...(tags.length ? { tags } : {}),
  };
}

function documentKindOf(file: VaultSummary): 'note' | 'excerpt' | 'material' {
  const projected = cardsFromFiles([file])[0];
  return projected?.kind ?? 'material';
}

function normalizeCardTags(raw?: string[]): string[] {
  if (!raw?.length) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    const cleaned = entry.trim().replace(/^#+/, '').trim();
    if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }
  return result;
}

function hasLeadingYamlFrontmatter(body: string): boolean {
  if (!/^\uFEFF?---\r?\n/.test(body)) return false;
  const { frontmatter } = splitMarkdown(body);
  if (!frontmatter.trim()) return false;
  try {
    const parsed = parseMetadata(frontmatter);
    return Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
}

function formatCardWikilink(id: string, title: string): string {
  const label = title.replace(/[\]|\n]/g, ' ').trim();
  return `[[${id}|${label || id}]]`;
}

function encodeCursor(sortKey: string): string {
  return `cur:${Buffer.from(sortKey, 'utf8').toString('base64url')}`;
}

function decodeCursor(cursor: string): string {
  if (!cursor.startsWith('cur:')) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_RANGE');
  const raw = cursor.slice(4);
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_RANGE');
  return Buffer.from(raw, 'base64url').toString('utf8');
}

function documentSortKey(file: VaultSummary): string {
  return `${documentHandle(file)}\0${hashText(file.path).slice(0, 8)}`;
}

function narrowMatches(matches: VaultSummary[], ambiguousCode: string): VaultSummary | undefined {
  if (matches.length <= 1) return matches[0];
  const primary = matches.filter(file => !isConflictCopy(file));
  if (primary.length === 1) return primary[0];
  throw new KnowledgeServiceError(ambiguousCode);
}

function findByObjectId(vaultId: string, files: VaultSummary[], rawId: string): VaultSummary | undefined {
  const trimmed = rawId.trim();
  if (!trimmed) return undefined;
  if (isSystemPath(trimmed)) throw new KnowledgeServiceError('KNOWLEDGE_SYSTEM_PATH');

  // Support bookshelf book_id format (`<vaultId>:<documentIdOrPath>`).
  const vaultPrefix = `${vaultId}:`;
  if (trimmed.startsWith(vaultPrefix)) {
    const inner = trimmed.slice(vaultPrefix.length);
    if (isSystemPath(inner)) throw new KnowledgeServiceError('KNOWLEDGE_SYSTEM_PATH');
    const byDoc = narrowMatches(files.filter(file => file.documentId === inner), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
    if (byDoc) return byDoc;
    const byPath = files.find(file => file.path === inner);
    if (byPath) return byPath;
  }

  if (trimmed.startsWith('card:')) {
    const bare = trimmed.slice('card:'.length);
    return narrowMatches(files.filter(file => metadataOf(file).card_id === bare), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
  }
  if (trimmed.startsWith('document:')) {
    const docId = trimmed.slice('document:'.length);
    return narrowMatches(files.filter(file => file.documentId === docId), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
  }
  if (trimmed.startsWith('path:')) {
    const targetPath = trimmed.slice('path:'.length);
    checkPath(targetPath);
    return files.find(file => file.path === targetPath);
  }
  if (trimmed.startsWith('ref:')) {
    return narrowMatches(files.filter(file => refHandle(file.path) === trimmed), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
  }

  const byCardId = narrowMatches(files.filter(file => metadataOf(file).card_id === trimmed), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
  if (byCardId) return byCardId;
  const byDocId = narrowMatches(files.filter(file => file.documentId === trimmed), 'KNOWLEDGE_AMBIGUOUS_CARD_ID');
  if (byDocId) return byDocId;
  if (isVaultPath(trimmed)) {
    const byPath = files.find(file => file.path === trimmed);
    if (byPath) return byPath;
  }
  return undefined;
}

function resolveTargetFile(vaultId: string, files: VaultSummary[], ref: { id?: string; path?: string; card_id?: string }): VaultSummary {
  const idRef = ref.id ?? ref.card_id;
  if (ref.path) {
    checkPath(ref.path);
    const byPath = files.find(file => file.path === ref.path);
    if (!byPath) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
    if (idRef) {
      const byId = findByObjectId(vaultId, files, idRef);
      if (!byId || byId.path !== byPath.path) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
    }
    return byPath;
  }
  if (idRef) {
    const byId = findByObjectId(vaultId, files, idRef);
    if (!byId) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
    return byId;
  }
  throw new KnowledgeServiceError('INVALID_KNOWLEDGE_PATH');
}

async function resolveWhiteboardFile(
  service: LibraryService,
  vaultId: string,
  files: VaultSummary[],
  ref: { board_id?: string; path?: string },
): Promise<VaultSummary> {
  const boards = files.filter(isWhiteboard);
  if (ref.path) {
    checkPath(ref.path);
    const target = files.find(file => file.path === ref.path);
    if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
    if (!isWhiteboard(target)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
    return target;
  }
  if (!ref.board_id?.trim()) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_PATH');
  const trimmed = ref.board_id.trim();
  if (isSystemPath(trimmed)) throw new KnowledgeServiceError('KNOWLEDGE_SYSTEM_PATH');

  const cachedPath = knownBoardIdPaths.get(`${vaultId}\0${trimmed}`);
  if (cachedPath) {
    const cachedBoard = boards.find(board => board.path === cachedPath);
    if (cachedBoard) return cachedBoard;
  }
  const byBoardId = narrowMatches(boards.filter(board => boardIdOf(vaultId, board) === trimmed), 'KNOWLEDGE_AMBIGUOUS_BOARD_ID');
  if (byBoardId) return byBoardId;
  const byDocId = narrowMatches(boards.filter(board => board.documentId === trimmed), 'KNOWLEDGE_AMBIGUOUS_BOARD_ID');
  if (byDocId) return byDocId;
  const byExactTitle = narrowMatches(boards.filter(board => displayTitle(board) === trimmed), 'KNOWLEDGE_AMBIGUOUS_BOARD_ID');
  if (byExactTitle) return byExactTitle;
  const lowered = trimmed.toLocaleLowerCase();
  const byFoldedTitle = narrowMatches(boards.filter(board => displayTitle(board).toLocaleLowerCase() === lowered), 'KNOWLEDGE_AMBIGUOUS_BOARD_ID');
  if (byFoldedTitle) return byFoldedTitle;
  if (isVaultPath(trimmed)) {
    const byPath = boards.find(board => board.path === trimmed);
    if (byPath) return byPath;
  }
  // Synced .canvas summaries from relay omit excerpt; scan local canvas bodies on cold cache for wb-* IDs.
  if (trimmed.startsWith('wb-')) {
    for (const board of boards) {
      if (!isCanvasPath(board.path)) continue;
      try {
        const text = await service.readText(vaultId, board);
        const extracted = boardIdFromExcerpt(text);
        if (extracted) rememberBoardId(vaultId, extracted, board.path);
        if (extracted === trimmed) return board;
      } catch { /* Offline or unreadable canvas skipped cleanly. */ }
    }
  }
  throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
}

function resolveSourceCard(vaultId: string, files: VaultSummary[], source: KnowledgeCardSourceInput) {
  if (typeof source === 'string') {
    const found = findByObjectId(vaultId, files, source);
    if (!found) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
    return cardRef(found);
  }
  checkPath(source.path);
  const found = resolveCard(source, files) ?? files.find(file => file.path === source.path);
  return found ? cardRef(found) : { id: source.id, path: source.path };
}

function uniqueBoardId(used: Set<string>, prefix: string): string {
  for (;;) {
    const candidate = `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

function chooseCardPosition(
  board: Whiteboard,
  options: { x?: number; y?: number; width: number; height: number; anchorNodeId?: string },
): { x: number; y: number } {
  if (typeof options.x === 'number' && typeof options.y === 'number') {
    return { x: Math.round(options.x), y: Math.round(options.y) };
  }
  if (!board.items.length) return { x: 120, y: 120 };
  const anchor = options.anchorNodeId ? board.items.find(item => item.id === options.anchorNodeId) : undefined;
  const maxRight = Math.max(...board.items.map(item => item.x + item.width));
  const y = anchor ? anchor.y : Math.min(...board.items.map(item => item.y));
  return { x: Math.round(maxRight + 48), y: Math.round(y) };
}

function pendingCreateIdOf(service: LibraryService, vaultId: string, filePath: string): string | undefined {
  return service.getSnapshot().pending.find(
    edit => edit.vaultId === vaultId && edit.path === filePath && edit.baseRevision === 0,
  )?.id;
}

/**
 * Unified Desktop KOS knowledge tool adapter backed directly by LibraryService.
 * UI, Bookshelf, Web Clipper, and Agent tools all read and write through the same
 * authoritative service (single outbox, shared full-text + PDF/EPUB search index, and trash).
 */
export async function executeKnowledgeRequest(
  service: LibraryService,
  request: KnowledgeRequest,
): Promise<Record<string, unknown>> {
  let writeStarted = false;
  try {
    await service.ready();
    const snapshot = service.getSnapshot();
    const vaults = snapshot.catalog.vaults;
    const freshness = snapshot.offline ? 'local_offline_cache' : 'library_service_cache';

    if (request.operation === 'vaults') {
      return {
        scope: 'library_service',
        vaults: vaults.map(({ id, name }) => ({ id, name })),
        freshness,
      };
    }

    if (!isVaultId(request.vault_id) || !vaults.some(v => v.id === request.vault_id)) {
      throw new KnowledgeServiceError('KNOWLEDGE_VAULT_NOT_AVAILABLE');
    }

    const vaultId = request.vault_id;
    const allFiles = service.files(vaultId).filter(file => !file.deleted);
    const files = allFiles.filter(file => !isSystemPath(file.path));

    if (request.operation === 'documents') {
      if (request.path_prefix) checkPath(request.path_prefix.replace(/\/$/, ''));
      if (request.after_path) checkPath(request.after_path);
      const afterKey = request.cursor ? decodeCursor(request.cursor) : undefined;
      const limit = Math.min(request.limit ?? 40, 100);
      const query = request.query?.trim();
      const kindFilter = request.kind && request.kind !== 'all' ? request.kind : undefined;
      const tagFilter = request.tag?.trim().replace(/^#+/, '').trim();
      const cards = cardsFromFiles(files);
      const cardByPath = new Map(cards.map(card => [card.file.path, card]));

      const matchesFilters = (file: VaultSummary) => {
        const card = cardByPath.get(file.path);
        if (!card) return false;
        if (kindFilter && card.kind !== kindFilter) return false;
        if (tagFilter && !card.tags.includes(tagFilter)) return false;
        if (request.path_prefix && !file.path.startsWith(request.path_prefix)) return false;
        if (request.after_path && file.path <= request.after_path) return false;
        if (afterKey && documentSortKey(file) <= afterKey) return false;
        return true;
      };

      if (query) {
        const result = await service.search(vaultId, query.slice(0, 200));
        const filtered = result.hits
          .filter(hit => !isSystemPath(hit.file.path) && matchesFilters(hit.file))
          .sort((a, b) => documentSortKey(a.file).localeCompare(documentSortKey(b.file)));
        const matches: Array<Record<string, unknown>> = [];
        let nextCursor: string | null = null, resultBytes = 0;
        for (let i = 0; i < filtered.length; i++) {
          const hit = filtered[i];
          const card = cardByPath.get(hit.file.path)!;
          const entry = {
            id: documentHandle(hit.file),
            title: card.title,
            kind: card.kind,
            ...cardSummaryMeta(hit.file),
            hash: hit.file.hash,
            excerpt: hit.snippet,
            ...(hit.location ? { location: hit.location } : {}),
            ...(hit.label ? { label: hit.label } : {}),
          };
          const bytes = Buffer.byteLength(JSON.stringify(entry));
          if (matches.length && resultBytes + bytes > 64_000) {
            nextCursor = encodeCursor(documentSortKey(filtered[i - 1].file));
            break;
          }
          matches.push(entry);
          resultBytes += bytes;
          if (matches.length >= limit) {
            nextCursor = i + 1 < filtered.length ? encodeCursor(documentSortKey(hit.file)) : null;
            break;
          }
        }
        return {
          scope: 'library_service',
          freshness,
          documents: matches,
          next_cursor: nextCursor,
          partial: result.covered < result.total || result.more,
          covered: result.covered,
          total: result.total,
          coverage: 'library_text_and_book_index',
        };
      }

      const sorted = cards
        .filter(card => matchesFilters(card.file))
        .sort((a, b) => documentSortKey(a.file).localeCompare(documentSortKey(b.file)));
      const documents: Array<Record<string, unknown>> = [];
      let nextCursor: string | null = null, resultBytes = 0;
      for (let i = 0; i < sorted.length; i++) {
        const card = sorted[i];
        const file = card.file;
        const entry = {
          id: documentHandle(file),
          title: card.title,
          kind: card.kind,
          ...cardSummaryMeta(file),
          format: textPath(file.path) ? 'text' : 'attachment',
          revision: file.revision,
        };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        if (documents.length && resultBytes + bytes > 64_000) {
          nextCursor = encodeCursor(documentSortKey(sorted[i - 1].file));
          break;
        }
        documents.push(entry);
        resultBytes += bytes;
        if (documents.length >= limit) {
          nextCursor = i + 1 < sorted.length ? encodeCursor(documentSortKey(file)) : null;
          break;
        }
      }
      return {
        scope: 'library_service',
        freshness,
        documents,
        next_cursor: nextCursor,
        partial: false,
        coverage: 'library_catalog',
      };
    }

    if (request.operation === 'move') {
      checkPath(request.from_path);
      checkPath(request.to_path);
      if (isLegacyNumberedPath(request.to_path)) throw new KnowledgeServiceError('KNOWLEDGE_LEGACY_PATH');
      if (isNestedCardPath(request.to_path)) throw new KnowledgeServiceError('KNOWLEDGE_NESTED_CARD_PATH');
      if (isNestedMaterialPath(request.to_path)) throw new KnowledgeServiceError('KNOWLEDGE_NESTED_PATH');
      if (request.from_path === request.to_path) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_PATH');
      const target = files.find(file => file.path === request.from_path);
      if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      if (!target.documentId || !target.revision) throw new KnowledgeServiceError('KNOWLEDGE_SYNC_REQUIRED');
      if (target.revision !== request.expected_revision) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      if (files.some(file => file.path === request.to_path)) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      writeStarted = true;
      await service.move(vaultId, request.from_path, request.to_path, request.expected_revision);
      return {
        scope: 'library_service',
        status: 'local_queued',
        sync_status: 'queued',
        from: request.from_path,
        to: request.to_path,
        document_id: target.documentId,
        previous_revision: target.revision,
      };
    }

    if (request.operation === 'highlights') {
      const limit = Math.min(request.limit ?? 50, 100);
      const keyword = request.query?.trim().toLocaleLowerCase();
      const matchesKeyword = (fields: Array<string | undefined>) =>
        !keyword || fields.some(value => value?.toLocaleLowerCase().includes(keyword));

      if (request.id || request.path) {
        const target = resolveTargetFile(vaultId, files, { id: request.id, path: request.path });
        const { record } = await restoreReaderContext(service, vaultId, target, allFiles, { drafts: false });
        const deleted = record?.deleted ?? {};
        const entries: Array<Record<string, unknown>> = [];
        for (const mark of record?.annotations ?? []) {
          if (typeof mark?.id !== 'string' || typeof mark.text !== 'string') continue;
          if (Object.hasOwn(deleted, mark.id) && mark.updatedAt <= deleted[mark.id]) continue;
          if (!matchesKeyword([mark.text, mark.note, mark.positionLabel])) continue;
          entries.push({
            id: mark.id,
            origin: 'mark',
            by: 'human',
            text: mark.text,
            note: mark.note ?? '',
            label: mark.positionLabel ?? '',
            location: mark.location ?? '',
            ...(mark.color ? { color: mark.color } : {}),
            at: mark.createdAt ?? mark.updatedAt ?? '',
          });
        }
        const resourceNote = findResourceNote(target, files);
        if (resourceNote) {
          try {
            const noteText = await service.readText(vaultId, resourceNote);
            for (const entry of parseResourceEntries(noteText)) {
              if (!matchesKeyword([entry.text, entry.label])) continue;
              entries.push({
                id: entry.id,
                origin: 'note',
                by: entry.by,
                text: entry.text,
                note: '',
                label: entry.label ?? '',
                location: entry.location ?? '',
                at: String(resourceNote.modifiedAt),
              });
            }
          } catch { /* Offline resource note skipped cleanly. */ }
        }
        const bounded: Array<Record<string, unknown>> = [];
        let resultBytes = 0;
        for (const entry of entries.slice(0, limit)) {
          const bytes = Buffer.byteLength(JSON.stringify(entry));
          if (bounded.length && resultBytes + bytes > 64_000) break;
          bounded.push(entry);
          resultBytes += bytes;
        }
        return {
          scope: 'library_service',
          freshness,
          source_id: documentHandle(target),
          title: displayTitle(target),
          progress: record?.progress ?? null,
          highlights: bounded,
          total_matched: entries.length,
          truncated: bounded.length < entries.length,
        };
      }

      const collected = await collectHighlights(service, vaultId);
      const matched = collected.items
        .filter(item => matchesKeyword([item.text, item.note, item.sourceTitle, item.label]))
        .sort((a, b) => b.at.localeCompare(a.at));
      const bounded: Array<Record<string, unknown>> = [];
      let resultBytes = 0;
      for (const item of matched.slice(0, limit)) {
        const entry = {
          origin: item.origin,
          by: item.by,
          source_id: item.source ? documentHandle(item.source) : null,
          source_title: item.sourceTitle,
          text: item.text,
          note: item.note,
          label: item.label,
          location: item.location,
          ...(item.color ? { color: item.color } : {}),
          at: item.at,
        };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        if (bounded.length && resultBytes + bytes > 64_000) break;
        bounded.push(entry);
        resultBytes += bytes;
      }
      return {
        scope: 'library_service',
        freshness,
        highlights: bounded,
        total_matched: matched.length,
        truncated: bounded.length < matched.length,
        unreadable: collected.unreadable,
      };
    }

    if (request.operation === 'whiteboards') {
      const limit = Math.min(request.limit ?? 40, 100);
      const keyword = request.query?.trim().toLocaleLowerCase();
      const boards = files
        .filter(file => isWhiteboard(file))
        .filter(file => !keyword || displayTitle(file).toLocaleLowerCase().includes(keyword))
        .sort((a, b) => b.modifiedAt - a.modifiedAt || displayTitle(a).localeCompare(displayTitle(b)));
      const entries: Array<Record<string, unknown>> = [];
      let resultBytes = 0;
      for (const board of boards.slice(0, limit)) {
        const entry = {
          board_id: boardIdOf(vaultId, board),
          title: displayTitle(board),
          revision: board.revision,
          format: isCanvasPath(board.path) ? 'canvas' : 'markdown',
          modified_at: board.modifiedAt,
        };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        if (entries.length && resultBytes + bytes > 64_000) break;
        entries.push(entry);
        resultBytes += bytes;
      }
      return {
        scope: 'library_service',
        freshness,
        whiteboards: entries,
        total: boards.length,
        truncated: entries.length < boards.length,
      };
    }

    if (request.operation === 'create_whiteboard') {
      const name = normalizedBoardName(request.title);
      if (!name) throw new KnowledgeServiceError('INVALID_WHITEBOARD');
      const liveBoards = files.filter(isWhiteboard);
      const duplicate = liveBoards.find(board => displayTitle(board).toLocaleLowerCase() === name.toLocaleLowerCase());
      if (duplicate) {
        return {
          ok: false,
          errorCode: 'KNOWLEDGE_CONFLICT',
          hint: `名为「${name}」的白板已存在，无需重复创建；请直接使用 existing_board.board_id 读取或放卡。`,
          existing_board: {
            board_id: boardIdOf(vaultId, duplicate),
            title: displayTitle(duplicate),
            revision: duplicate.revision,
          },
        };
      }
      // Keep names in Trash reserved so a new board cannot replace a recoverable deleted board.
      const trash = snapshot.catalog.trash?.[vaultId] ?? [];
      const taken = new Set([...allFiles, ...trash].map(file => file.path.toLocaleLowerCase()));
      let boardPath = `${WHITEBOARDS_ROOT}${name}.canvas`;
      for (let index = 2; taken.has(boardPath.toLocaleLowerCase()); index++) {
        boardPath = `${WHITEBOARDS_ROOT}${name} ${index}.canvas`;
      }
      const boardId = `wb-${uniqueId()}`;
      const initial = serializeCanvas({
        version: 1,
        items: [],
        links: [],
        canvas: { nodes: [], edges: [], rest: { umeda: { board_id: boardId } } },
      });
      writeStarted = true;
      await service.saveText(vaultId, boardPath, initial, 0);
      rememberBoardId(vaultId, boardId, boardPath);
      const lockKey = `${vaultId}\0${boardPath}`;
      recordAgentBoardWrite(lockKey, [0], hashText(initial));
      const saved = service.files(vaultId).find(file => !file.deleted && file.path === boardPath);
      return {
        scope: 'library_service',
        freshness: 'library_service_cache',
        board_id: boardId,
        title: saved ? displayTitle(saved) : name,
        revision: saved?.revision ?? 0,
        format: 'canvas',
        status: 'local_saved',
        sync_status: 'queued',
      };
    }

    if (request.operation === 'read_whiteboard') {
      const target = await resolveWhiteboardFile(service, vaultId, files, { board_id: request.board_id, path: request.path });
      const text = await service.readText(vaultId, target);
      const extractedBoardId = boardIdFromExcerpt(text);
      if (extractedBoardId) rememberBoardId(vaultId, extractedBoardId, target.path);
      const hash = hashText(text);
      let board: Whiteboard;
      try { board = readBoardText(target.path, text); }
      catch { throw new KnowledgeServiceError('INVALID_WHITEBOARD'); }
      const items: Array<Record<string, unknown>> = [];
      let resultBytes = 0;
      for (const item of board.items) {
        const resolved = item.card ? resolveCard(item.card, files) : undefined;
        const entry = {
          id: item.id,
          kind: item.kind,
          x: item.x,
          y: item.y,
          width: item.width,
          height: item.height,
          ...(item.kind === 'card' && item.card ? {
            card_id: resolved ? documentHandle(resolved) : item.card.id,
            card_title: resolved ? displayTitle(resolved) : item.card.path.split('/').at(-1)!.replace(/\.md$/i, ''),
            resolved: !!resolved,
            ...(item.previewPage ? { preview_page: item.previewPage } : {}),
          } : {}),
          ...(item.text !== undefined ? { text: item.text.slice(0, 2000) } : {}),
        };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        if (items.length && resultBytes + bytes > 56_000) break;
        items.push(entry);
        resultBytes += bytes;
      }
      return {
        scope: 'library_service',
        freshness,
        board_id: boardIdOf(vaultId, target),
        title: displayTitle(target),
        hash,
        revision: target.revision,
        format: isCanvasPath(target.path) ? 'canvas' : 'markdown',
        items,
        total_items: board.items.length,
        truncated: items.length < board.items.length,
        links: board.links.map(link => ({
          id: link.id,
          from: link.from,
          to: link.to,
          ...(link.label ? { label: link.label } : {}),
        })),
      };
    }

    if (request.operation === 'place_whiteboard_card') {
      const initialBoard = await resolveWhiteboardFile(service, vaultId, files, { board_id: request.board_id, path: request.board_path });
      if (!isCanvasPath(initialBoard.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
      const lockKey = `${vaultId}\0${initialBoard.path}`;

      return await withBoardLock(lockKey, async () => {
        const liveFiles = service.files(vaultId).filter(file => !file.deleted && !isSystemPath(file.path));
        const boardFile = liveFiles.find(file => file.path === initialBoard.path);
        if (!boardFile) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
        const cardFile = resolveTargetFile(vaultId, liveFiles, { card_id: request.card_id, path: request.card_path });
        if (isWhiteboard(cardFile)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');

        const createId = boardFile.revision === 0 ? pendingCreateIdOf(service, vaultId, boardFile.path) : undefined;
        const rawBoard = await service.readText(vaultId, boardFile);
        const rawHash = hashText(rawBoard);
        const exactRevision = boardFile.revision === request.expected_revision;
        if (!exactRevision && !matchesRecentAgentBoardWrite(lockKey, request.expected_revision, rawHash)) {
          throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
        }

        let board: Whiteboard;
        try { board = parseCanvas(rawBoard); }
        catch { throw new KnowledgeServiceError('INVALID_WHITEBOARD'); }

        if (request.connect_from_node_id && !board.items.some(item => item.id === request.connect_from_node_id)) {
          throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
        }

        const ref = cardRef(cardFile);
        const existingNode = board.items.find(item => item.kind === 'card' && item.card?.id === ref.id);
        const usedNodeIds = new Set([...board.items.map(item => item.id), ...(board.canvas?.nodes ?? []).map(n => String(n.id ?? ''))]);
        const usedLinkIds = new Set([...board.links.map(link => link.id), ...(board.canvas?.edges ?? []).map(e => String(e.id ?? ''))]);
        const boardMeta = {
          board_id: boardIdOf(vaultId, boardFile),
          board_title: displayTitle(boardFile),
          card_id: documentHandle(cardFile),
          card_title: displayTitle(cardFile),
          revision: boardFile.revision,
        };

        if (existingNode) {
          if (!request.connect_from_node_id) {
            return {
              scope: 'library_service',
              status: 'already_placed',
              node_id: existingNode.id,
              ...boardMeta,
            };
          }
          const existingLink = board.links.find(link => link.from === request.connect_from_node_id && link.to === existingNode.id);
          if (existingLink) {
            return {
              scope: 'library_service',
              status: 'already_placed',
              node_id: existingNode.id,
              link_id: existingLink.id,
              ...boardMeta,
            };
          }
          const linkId = uniqueBoardId(usedLinkIds, 'edge');
          const nextLink: BoardLink = {
            id: linkId,
            from: request.connect_from_node_id,
            to: existingNode.id,
            ...(request.link_label ? { label: request.link_label } : {}),
          };
          const serialized = serializeCanvas({ ...board, links: [...board.links, nextLink] });
          if (Buffer.byteLength(serialized, 'utf8') > VAULT_FILE_MAX_BYTES) throw new KnowledgeServiceError('KNOWLEDGE_FILE_TOO_LARGE');
          writeStarted = true;
          await service.saveText(vaultId, boardFile.path, serialized, boardFile.revision, createId ? { fromEditId: createId } : undefined);
          recordAgentBoardWrite(lockKey, [request.expected_revision, boardFile.revision], hashText(serialized));
          return {
            scope: 'library_service',
            status: 'local_saved',
            sync_status: 'queued',
            node_id: existingNode.id,
            link_id: linkId,
            ...boardMeta,
          };
        }

        const width = Math.round(request.width ?? 320);
        const height = Math.round(request.height ?? 220);
        const { x, y } = chooseCardPosition(board, { x: request.x, y: request.y, width, height, anchorNodeId: request.connect_from_node_id });
        const nodeId = uniqueBoardId(usedNodeIds, 'node');
        const placement: Placement = {
          id: nodeId,
          kind: 'card',
          x,
          y,
          width,
          height,
          card: ref,
          ...(request.preview_page ? { previewPage: request.preview_page } : {}),
        };
        let linkId: string | undefined;
        const nextLinks = [...board.links];
        if (request.connect_from_node_id) {
          linkId = uniqueBoardId(usedLinkIds, 'edge');
          nextLinks.push({
            id: linkId,
            from: request.connect_from_node_id,
            to: nodeId,
            ...(request.link_label ? { label: request.link_label } : {}),
          });
        }
        const serialized = serializeCanvas({ ...board, items: [...board.items, placement], links: nextLinks });
        if (Buffer.byteLength(serialized, 'utf8') > VAULT_FILE_MAX_BYTES) throw new KnowledgeServiceError('KNOWLEDGE_FILE_TOO_LARGE');
        writeStarted = true;
        await service.saveText(vaultId, boardFile.path, serialized, boardFile.revision, createId ? { fromEditId: createId } : undefined);
        recordAgentBoardWrite(lockKey, [request.expected_revision, boardFile.revision], hashText(serialized));
        return {
          scope: 'library_service',
          status: 'local_saved',
          sync_status: 'queued',
          node_id: nodeId,
          ...(linkId ? { link_id: linkId } : {}),
          ...boardMeta,
          position: { x, y, width, height },
        };
      });
    }

    if (request.operation === 'create_card') {
      const title = request.title.trim();
      if (!title) throw new InvalidCardMetadataError();
      if (hasLeadingYamlFrontmatter(request.body)) throw new KnowledgeServiceError('INVALID_CARD_BODY_FRONTMATTER');
      const tags = normalizeCardTags(request.tags);
      let id: string;
      if (request.card_id !== undefined) {
        if (!validCardId(request.card_id)) throw new InvalidCardMetadataError();
        id = request.card_id;
        const candidatePath = cardPathForId(id);
        if (files.some(file => file.path === candidatePath || metadataOf(file).card_id === id)) {
          throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
        }
      } else {
        do {
          id = uniqueId();
        } while (files.some(file => file.path === cardPathForId(id) || metadataOf(file).card_id === id));
      }
      const cardPath = cardPathForId(id);
      const sourceRef = request.source_card ? resolveSourceCard(vaultId, files, request.source_card) : undefined;
      const normalizedBody = request.body.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\n*$/, '');
      const raw = patchMarkdown('', {
        type: 'card',
        card_id: id,
        title,
        ...(request.card_kind === 'excerpt' ? { card_kind: 'excerpt' } : {}),
        ...(tags.length ? { tags } : {}),
        ...(sourceRef ? { source_card: sourceRef } : {}),
        ...(request.source_location?.trim() ? { source_location: request.source_location.trim() } : {}),
        ...(request.source_label?.trim() ? { source_label: request.source_label.trim() } : {}),
      }, normalizedBody ? `\n${normalizedBody}\n` : '\n');
      const stamped = stampAgentCard(cardPath, raw);
      if (Buffer.byteLength(stamped, 'utf8') > VAULT_FILE_MAX_BYTES) {
        throw new KnowledgeServiceError('KNOWLEDGE_FILE_TOO_LARGE');
      }
      writeStarted = true;
      await service.saveText(vaultId, cardPath, stamped, 0);
      const stampedHash = hashText(stamped);
      return {
        scope: 'library_service',
        freshness: 'library_service_cache',
        card_id: id,
        title,
        kind: request.card_kind ?? 'note',
        ...(tags.length ? { tags } : {}),
        wikilink: formatCardWikilink(id, title),
        hash: stampedHash,
        status: 'local_saved',
        sync_status: 'queued',
        history: 'new_document',
      };
    }

    if (request.operation === 'update_card') {
      if (!validHash(request.expected_hash)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_HASH');
      if (request.title === undefined && request.body === undefined && request.tags === undefined) {
        throw new InvalidCardMetadataError();
      }
      if (request.body !== undefined && hasLeadingYamlFrontmatter(request.body)) {
        throw new KnowledgeServiceError('INVALID_CARD_BODY_FRONTMATTER');
      }
      const target = resolveTargetFile(vaultId, files, { id: request.card_id });
      if (isWhiteboard(target) || !textPath(target.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
      const createId = target.revision === 0 ? pendingCreateIdOf(service, vaultId, target.path) : undefined;
      const previous = await service.readText(vaultId, target);
      if (hashText(previous) !== request.expected_hash) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');

      const patch: Record<string, unknown> = {};
      if (request.title !== undefined) {
        const nextTitle = request.title.trim();
        if (!nextTitle) throw new InvalidCardMetadataError();
        patch.title = nextTitle;
      }
      if (request.tags !== undefined) {
        const nextTags = normalizeCardTags(request.tags);
        patch.tags = nextTags.length ? nextTags : undefined;
      }
      let nextBody: string | undefined;
      if (request.body !== undefined) {
        const normalizedBody = request.body.replace(/\r\n?/g, '\n').replace(/^\n+/, '').replace(/\n*$/, '');
        nextBody = normalizedBody ? `\n${normalizedBody}\n` : '\n';
      }
      const patched = patchMarkdown(previous, patch, nextBody);
      const stamped = stampAgentCard(target.path, patched, previous);
      if (Buffer.byteLength(stamped, 'utf8') > VAULT_FILE_MAX_BYTES) {
        throw new KnowledgeServiceError('KNOWLEDGE_FILE_TOO_LARGE');
      }
      writeStarted = true;
      await service.saveText(vaultId, target.path, stamped, target.revision, createId ? { fromEditId: createId } : undefined);
      const updated = service.files(vaultId).find(file => !file.deleted && file.path === target.path) ?? target;
      const updatedMeta = cardSummaryMeta(updated);
      const finalTitle = request.title?.trim() || displayTitle(updated);
      const finalId = updatedMeta.card_id ?? documentHandle(updated);
      return {
        scope: 'library_service',
        freshness: 'library_service_cache',
        card_id: finalId,
        title: finalTitle,
        ...(updatedMeta.tags ? { tags: updatedMeta.tags } : {}),
        wikilink: formatCardWikilink(finalId, finalTitle),
        hash: hashText(stamped),
        status: 'local_saved',
        sync_status: 'queued',
        history: 'previous_version_preserved',
      };
    }

    if (request.operation === 'trash') {
      if (!validHash(request.expected_hash)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_HASH');
      const target = resolveTargetFile(vaultId, files, { id: request.id, path: request.path, card_id: request.card_id });
      const currentHash = target.hash ?? (textPath(target.path) ? hashText(await service.readText(vaultId, target)) : null);
      if (currentHash !== request.expected_hash) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      if (!target.revision) throw new KnowledgeServiceError('KNOWLEDGE_SYNC_REQUIRED');
      writeStarted = true;
      await service.deleteFile(vaultId, target.path, target.revision);
      return {
        scope: 'library_service',
        status: 'trashed',
        recoverable: true,
        id: documentHandle(target),
        title: displayTitle(target),
        hash: currentHash,
      };
    }

    if (request.operation === 'read') {
      const target = resolveTargetFile(vaultId, files, { id: request.id, path: request.path, card_id: request.card_id });
      if (!textPath(target.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
      const text = await service.readText(vaultId, target);
      const hash = hashText(text);
      if (request.expected_hash !== undefined && request.expected_hash !== hash) {
        throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      }
      const offset = request.offset ?? 0;
      const limit = Math.min(request.limit ?? 16_000, 32_000);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length || limit < 1) {
        throw new KnowledgeServiceError('INVALID_KNOWLEDGE_RANGE');
      }
      return {
        scope: 'library_service',
        freshness,
        id: documentHandle(target),
        title: displayTitle(target),
        kind: documentKindOf(target),
        ...cardSummaryMeta(target),
        hash,
        text: text.slice(offset, offset + limit),
        offset,
        total_chars: text.length,
        next_offset: offset + limit < text.length ? offset + limit : null,
      };
    }

    // Hidden legacy operation === 'write' (retained for prepareReadingAiAction / prepareCardAiAction drafts)
    checkPath(request.path);
    if (!textPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
    if (request.expected_hash !== null && !validHash(request.expected_hash)) {
      throw new KnowledgeServiceError('INVALID_KNOWLEDGE_HASH');
    }
    const existing = files.find(file => file.path === request.path);
    let previous: string | undefined;
    if (request.expected_hash === null) {
      if (isLegacyNumberedPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_LEGACY_PATH');
      if (isNestedCardPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_NESTED_CARD_PATH');
      if (isNestedMaterialPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_NESTED_PATH');
      if (existing) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
    } else {
      if (!existing) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      previous = await service.readText(vaultId, existing);
      if (hashText(previous) !== request.expected_hash) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
    }
    const stamped = stampAgentCard(request.path, request.text, previous);
    if (Buffer.byteLength(stamped, 'utf8') > VAULT_FILE_MAX_BYTES) {
      throw new KnowledgeServiceError('KNOWLEDGE_FILE_TOO_LARGE');
    }
    writeStarted = true;
    await service.saveText(vaultId, request.path, stamped, existing?.revision ?? 0);
    const updated = service.files(vaultId).find(file => !file.deleted && file.path === request.path) ?? existing;
    return {
      scope: 'library_service',
      freshness: 'library_service_cache',
      id: updated ? documentHandle(updated) : refHandle(request.path),
      hash: hashText(stamped),
      status: 'local_saved',
      sync_status: 'queued',
      history: request.expected_hash === null ? 'new_document' : 'previous_version_preserved',
    };
  } catch (error) {
    const status = (error as { status?: number })?.status;
    const rawCode = error instanceof InvalidCardMetadataError
      ? 'INVALID_CARD_METADATA'
      : error instanceof KnowledgeServiceError
        ? error.message
        : status === 409
          ? 'KNOWLEDGE_CONFLICT'
          : status === 423
            ? 'KNOWLEDGE_SYNC_REQUIRED'
            : status === 404
              ? 'KNOWLEDGE_NOT_FOUND'
              : 'KNOWLEDGE_UNAVAILABLE';
    const conflict = rawCode === 'KNOWLEDGE_CONFLICT';
    return {
      ok: false,
      errorCode: rawCode,
      ...(writeStarted && !conflict ? { outcome: 'unknown' } : {}),
      hint: error instanceof InvalidCardMetadataError
        ? '卡片属性格式有误，原内容未改动。请检查标题或属性后重试。'
        : rawCode === 'INVALID_CARD_BODY_FRONTMATTER'
          ? 'body 参数只需传纯 Markdown 正文，请勿包含顶部 YAML 属性头；标题、标签和来源请通过 title / tags / source_card 参数传入。'
          : rawCode === 'INVALID_WHITEBOARD'
            ? '白板名称或格式有误，原内容未改动。'
            : rawCode === 'KNOWLEDGE_SYSTEM_PATH'
              ? '系统内部数据由 Umeda 维护，不对 Agent 开放读写或删除。请只操作用户卡片、资料与白板。'
              : rawCode === 'KNOWLEDGE_LEGACY_PATH' || rawCode === 'KNOWLEDGE_NESTED_CARD_PATH' || rawCode === 'KNOWLEDGE_NESTED_PATH'
                ? 'KOS 由应用扁平托管存储，禁止自建目录结构；新建卡片、案例或笔记请统一使用 create_knowledge_card 并通过 tags 分类，新建白板请使用 create_whiteboard。'
                : rawCode === 'KNOWLEDGE_AMBIGUOUS_CARD_ID'
                  ? '存在多份相同 ID 的文档（可能含冲突副本），请先通过列表核对后再操作。'
                  : rawCode === 'KNOWLEDGE_AMBIGUOUS_BOARD_ID'
                    ? '匹配到多张白板，请先调用 list_whiteboards 取得精确 board_id 再操作。'
                    : rawCode === 'KNOWLEDGE_SYNC_REQUIRED'
                      ? '文档仍有待同步修改或移动，请等同步完成后再操作。'
                      : conflict
                        ? '版本或内容已变化，或目标白板/卡片 ID 已存在；先重读再决定如何合并或操作。'
                        : writeStarted
                          ? '写入或删除结果未确认，先读取并核对状态，禁止自动重复操作。'
                          : '请检查 KOS 是否已初始化、目标 ID、格式与同步状态。',
    };
  }
}
