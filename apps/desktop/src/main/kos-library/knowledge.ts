import { createHash, randomUUID } from 'node:crypto';
import { isVaultId, isVaultPath, VAULT_FILE_MAX_BYTES } from '@umeda/device-link';
import type { KnowledgeRequest } from '@umeda/mcps';
import type { LibraryService } from '@umeda/kos-workbench/library/service';
import { InvalidCardMetadataError, stampAgentCard } from '@umeda/kos-workbench/cards/provenance';
import { cardRef, isCanvasPath, isWhiteboard, parseCanvas, readBoardText, resolveCard, serializeCanvas, type BoardLink, type Placement, type Whiteboard } from '@umeda/kos-workbench/cards/model';
import { collectHighlights } from '@umeda/kos-workbench/cards/highlights';
import { findResourceNote, parseResourceEntries } from '@umeda/kos-workbench/cards/resourceNote';
import { restoreReaderContext } from '@umeda/kos-workbench/reader/identity';
import { displayTitle } from '@umeda/kos-workbench/documents';
import { isLegacyNumberedPath, isSystemPath } from '@umeda/kos-workbench/library/paths';

class KnowledgeServiceError extends Error {}
const textPath = (relative: string) => /\.(?:md|markdown|txt)$/i.test(relative);
const validHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hashText = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const sourceOf = (vaultId: string, path: string, hash: string | null, documentId?: string) => ({
  vault_id: vaultId,
  path,
  ...(documentId ? { document_id: documentId } : {}),
  hash,
});

function checkPath(relative: string) {
  if (!isVaultPath(relative)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_PATH');
  if (isSystemPath(relative)) throw new KnowledgeServiceError('KNOWLEDGE_SYSTEM_PATH');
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
      const limit = Math.min(request.limit ?? 40, 100);
      const query = request.query?.trim();

      if (query) {
        const result = await service.search(vaultId, query.slice(0, 200));
        const filtered = result.hits
          .filter(hit => !isSystemPath(hit.file.path))
          .filter(hit => !request.path_prefix || hit.file.path.startsWith(request.path_prefix))
          .filter(hit => !request.after_path || hit.file.path > request.after_path)
          .sort((a, b) => a.file.path.localeCompare(b.file.path));
        const matches: Array<Record<string, unknown>> = [];
        let after: string | null = null, resultBytes = 0;
        for (let i = 0; i < filtered.length; i++) {
          const hit = filtered[i];
          const entry = {
            title: displayTitle(hit.file),
            source: sourceOf(vaultId, hit.file.path, hit.file.hash, hit.file.documentId),
            excerpt: hit.snippet,
            ...(hit.location ? { location: hit.location } : {}),
            ...(hit.label ? { label: hit.label } : {}),
          };
          const bytes = Buffer.byteLength(JSON.stringify(entry));
          if (matches.length && resultBytes + bytes > 64_000) {
            after = filtered[i - 1].file.path;
            break;
          }
          matches.push(entry);
          resultBytes += bytes;
          if (matches.length >= limit) {
            after = i + 1 < filtered.length ? hit.file.path : null;
            break;
          }
        }
        return {
          scope: 'library_service',
          freshness,
          documents: matches,
          next_after_path: after,
          partial: result.covered < result.total || result.more,
          covered: result.covered,
          total: result.total,
          coverage: 'library_text_and_book_index',
        };
      }

      const sorted = files
        .filter(file => (!request.path_prefix || file.path.startsWith(request.path_prefix)) && (!request.after_path || file.path > request.after_path))
        .sort((a, b) => a.path.localeCompare(b.path));
      const documents: Array<Record<string, unknown>> = [];
      let after: string | null = null, resultBytes = 0;
      for (let i = 0; i < sorted.length; i++) {
        const file = sorted[i];
        const entry = {
          path: file.path,
          title: displayTitle(file),
          ...(file.documentId ? { document_id: file.documentId } : {}),
          format: textPath(file.path) ? 'text' : 'attachment',
          revision: file.revision,
        };
        const bytes = Buffer.byteLength(JSON.stringify(entry));
        if (documents.length && resultBytes + bytes > 64_000) {
          after = sorted[i - 1].path;
          break;
        }
        documents.push(entry);
        resultBytes += bytes;
        if (documents.length >= limit) {
          after = i + 1 < sorted.length ? file.path : null;
          break;
        }
      }
      return {
        scope: 'library_service',
        freshness,
        documents,
        next_after_path: after,
        partial: false,
        coverage: 'library_paths',
      };
    }

    if (request.operation === 'move') {
      checkPath(request.from_path);
      checkPath(request.to_path);
      if (isLegacyNumberedPath(request.to_path)) throw new KnowledgeServiceError('KNOWLEDGE_LEGACY_PATH');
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

      if (request.path) {
        checkPath(request.path);
        const target = files.find(file => file.path === request.path);
        if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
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
          source: sourceOf(vaultId, target.path, target.hash, target.documentId),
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
          source: item.source ? sourceOf(vaultId, item.source.path, item.source.hash, item.source.documentId) : null,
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
        .filter(file => !keyword || displayTitle(file).toLocaleLowerCase().includes(keyword) || file.path.toLocaleLowerCase().includes(keyword))
        .sort((a, b) => b.modifiedAt - a.modifiedAt || a.path.localeCompare(b.path));
      const entries: Array<Record<string, unknown>> = [];
      let resultBytes = 0;
      for (const board of boards.slice(0, limit)) {
        const entry = {
          path: board.path,
          title: displayTitle(board),
          ...(board.documentId ? { document_id: board.documentId } : {}),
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

    if (request.operation === 'read_whiteboard') {
      checkPath(request.path);
      const target = files.find(file => file.path === request.path);
      if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      if (!isWhiteboard(target)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
      const text = await service.readText(vaultId, target);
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
            card_id: item.card.id,
            card_path: resolved?.path ?? item.card.path,
            card_title: resolved ? displayTitle(resolved) : item.card.path.split('/').at(-1)!,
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
        title: displayTitle(target),
        source: sourceOf(vaultId, target.path, hash, target.documentId),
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
      checkPath(request.board_path);
      checkPath(request.card_path);
      const boardFile = files.find(file => file.path === request.board_path);
      if (!boardFile) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      if (!isCanvasPath(boardFile.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');
      if (boardFile.revision !== request.expected_revision) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      const cardFile = files.find(file => file.path === request.card_path);
      if (!cardFile) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      if (isWhiteboard(cardFile)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');

      const rawBoard = await service.readText(vaultId, boardFile);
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

      if (existingNode) {
        if (!request.connect_from_node_id) {
          return {
            scope: 'library_service',
            status: 'already_placed',
            node_id: existingNode.id,
            board_path: boardFile.path,
            card_path: cardFile.path,
            revision: boardFile.revision,
          };
        }
        const existingLink = board.links.find(link => link.from === request.connect_from_node_id && link.to === existingNode.id);
        if (existingLink) {
          return {
            scope: 'library_service',
            status: 'already_placed',
            node_id: existingNode.id,
            link_id: existingLink.id,
            board_path: boardFile.path,
            card_path: cardFile.path,
            revision: boardFile.revision,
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
        await service.saveText(vaultId, boardFile.path, serialized, boardFile.revision);
        return {
          scope: 'library_service',
          status: 'local_saved',
          sync_status: 'queued',
          node_id: existingNode.id,
          link_id: linkId,
          board_path: boardFile.path,
          card_path: cardFile.path,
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
      await service.saveText(vaultId, boardFile.path, serialized, boardFile.revision);
      return {
        scope: 'library_service',
        status: 'local_saved',
        sync_status: 'queued',
        node_id: nodeId,
        ...(linkId ? { link_id: linkId } : {}),
        board_path: boardFile.path,
        card_path: cardFile.path,
        position: { x, y, width, height },
      };
    }

    checkPath(request.path);

    if (request.operation === 'trash') {
      if (!validHash(request.expected_hash)) throw new KnowledgeServiceError('INVALID_KNOWLEDGE_HASH');
      const target = files.find(file => file.path === request.path);
      if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
      const currentHash = target.hash ?? (textPath(target.path) ? hashText(await service.readText(vaultId, target)) : null);
      if (currentHash !== request.expected_hash) throw new KnowledgeServiceError('KNOWLEDGE_CONFLICT');
      if (!target.revision) throw new KnowledgeServiceError('KNOWLEDGE_SYNC_REQUIRED');
      writeStarted = true;
      await service.deleteFile(vaultId, target.path, target.revision);
      return {
        scope: 'library_service',
        status: 'trashed',
        recoverable: true,
        source: sourceOf(vaultId, target.path, currentHash, target.documentId),
      };
    }

    if (!textPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_UNSUPPORTED_FORMAT');

    if (request.operation === 'read') {
      const target = files.find(file => file.path === request.path);
      if (!target) throw new KnowledgeServiceError('KNOWLEDGE_NOT_FOUND');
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
        title: displayTitle(target),
        source: sourceOf(vaultId, target.path, hash, target.documentId),
        text: text.slice(offset, offset + limit),
        offset,
        total_chars: text.length,
        next_offset: offset + limit < text.length ? offset + limit : null,
      };
    }

    // operation === 'write'
    if (request.expected_hash !== null && !validHash(request.expected_hash)) {
      throw new KnowledgeServiceError('INVALID_KNOWLEDGE_HASH');
    }
    const existing = files.find(file => file.path === request.path);
    let previous: string | undefined;
    if (request.expected_hash === null) {
      if (isLegacyNumberedPath(request.path)) throw new KnowledgeServiceError('KNOWLEDGE_LEGACY_PATH');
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
    return {
      scope: 'library_service',
      freshness: 'library_service_cache',
      source: sourceOf(vaultId, request.path, hashText(stamped), existing?.documentId),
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
        ? '卡片属性格式有误，原内容未改动。请修复 Markdown 顶部的 YAML 后再保存。'
        : rawCode === 'INVALID_WHITEBOARD'
          ? '白板文件格式有误，原内容未改动。'
          : rawCode === 'KNOWLEDGE_SYSTEM_PATH'
            ? '系统文件由 Umeda 维护，不对 Agent 开放读写、移动或删除。请只操作用户内容。'
            : rawCode === 'KNOWLEDGE_LEGACY_PATH'
              ? '旧数字前缀目录已废弃，禁止新建或移入文件。请改用规范目录：笔记/卡片写 cards/<名称或ID>.md，外部资料/摘录写 materials/<名称>.md，书籍放 书籍/。'
              : rawCode === 'KNOWLEDGE_SYNC_REQUIRED'
                ? '文档仍有待同步修改或移动，请等同步完成后再操作。'
                : conflict
                  ? '版本或内容已变化，或目标路径已存在；先重读再决定如何合并、移动或删除。'
                  : writeStarted
                    ? '写入、移动或删除结果未确认，先读取并核对状态，禁止自动重复操作。'
                    : '请检查 KOS 是否已初始化、路径、格式与同步状态。',
    };
  }
}
