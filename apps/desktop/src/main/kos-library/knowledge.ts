import { createHash } from 'node:crypto';
import { isVaultId, isVaultPath, VAULT_FILE_MAX_BYTES } from '@umeda/device-link';
import type { KnowledgeRequest } from '@umeda/mcps';
import type { LibraryService } from '@umeda/kos-workbench/library/service';
import { InvalidCardMetadataError, stampAgentCard } from '@umeda/kos-workbench/cards/provenance';
import { isSystemPath } from '@umeda/kos-workbench/library/paths';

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

    if (request.operation === 'vaults') {
      return {
        scope: 'library_service',
        vaults: vaults.map(({ id, name }) => ({ id, name })),
        freshness: snapshot.offline ? 'local_offline_cache' : 'library_service_cache',
      };
    }

    if (!isVaultId(request.vault_id) || !vaults.some(v => v.id === request.vault_id)) {
      throw new KnowledgeServiceError('KNOWLEDGE_VAULT_NOT_AVAILABLE');
    }

    const vaultId = request.vault_id;
    const files = service.files(vaultId).filter(file => !file.deleted && !isSystemPath(file.path));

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
          freshness: snapshot.offline ? 'local_offline_cache' : 'library_service_cache',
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
        freshness: snapshot.offline ? 'local_offline_cache' : 'library_service_cache',
        documents,
        next_after_path: after,
        partial: false,
        coverage: 'library_paths',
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
        freshness: snapshot.offline ? 'local_offline_cache' : 'library_service_cache',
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
        : rawCode === 'KNOWLEDGE_SYSTEM_PATH'
          ? '系统文件由 Umeda 维护，不对 Agent 开放读写或删除。请只操作用户内容。'
          : rawCode === 'KNOWLEDGE_SYNC_REQUIRED'
            ? '文档仍有待同步修改或移动，请等同步完成后再操作。'
            : conflict
              ? '内容已变化或创建目标已存在；先重读正文，再决定如何合并或删除。'
              : writeStarted
                ? '写入或删除结果未确认，先读取并核对状态，禁止自动重复操作。'
                : '请检查资料库是否已初始化、路径、格式与同步状态。',
    };
  }
}
