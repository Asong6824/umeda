import { isVaultPath, type VaultSummary } from '@umeda/device-link';
import { parseMetadata } from '../documents';
import { CARDS_ROOT, MATERIALS_ROOT, isSystemPath, isUmedaSystemPath } from './paths';

export type LegacyMoveReason =
  | 'legacy_inbox'
  | 'legacy_material'
  | 'legacy_book'
  | 'legacy_processing'
  | 'legacy_knowledge'
  | 'legacy_project_note'
  | 'legacy_workbench_note';

export type LegacyTrashReason =
  | 'legacy_framework_doc'
  | 'legacy_system_doc'
  | 'legacy_auto_dashboard'
  | 'broken_finder_alias'
  | 'unpacked_epub_duplicate'
  | 'acceptance_fixture';

export type LegacySkipReason =
  | 'pending_change'
  | 'sync_required'
  | 'invalid_target'
  | 'target_conflict';

export interface LegacyConvergenceMove {
  from: string;
  to: string;
  documentId?: string;
  revision: number;
  hash: string | null;
  reason: LegacyMoveReason;
}

export interface LegacyConvergenceTrash {
  path: string;
  documentId?: string;
  revision: number;
  hash: string | null;
  reason: LegacyTrashReason;
}

export interface LegacyConvergenceSkip {
  path: string;
  to?: string;
  reason: LegacySkipReason;
}

export interface LegacyConvergencePlan {
  moves: LegacyConvergenceMove[];
  trashes: LegacyConvergenceTrash[];
  skipped: LegacyConvergenceSkip[];
}

const LEGACY_ROOT_FRAMEWORK_DOCS = new Set(['AGENTS.md', 'CLAUDE.md', 'README.md', '80_Skills/README.md']);
const BOOKSHELF_ROOT = '书籍/';

function safeMetadata(file: VaultSummary): Record<string, unknown> {
  try { return parseMetadata(file.frontmatter); }
  catch { return {}; }
}

function hasTag(meta: Record<string, unknown>, target: string): boolean {
  return Array.isArray(meta.tags) && meta.tags.some(tag => typeof tag === 'string' && tag === target);
}

function unpackedEpubTitle(filePath: string): string | null {
  const match = /^11_原材料\/书籍\/([^/]+)\.epub\/.+/i.exec(filePath);
  return match ? match[1].trim() : null;
}

function hasMatchingIntactBook(titleStem: string, files: readonly VaultSummary[]): boolean {
  const needle = titleStem.toLocaleLowerCase();
  return files.some(file => {
    if (file.deleted || !file.path.startsWith(BOOKSHELF_ROOT) || !/\.epub$/i.test(file.path)) return false;
    const base = file.path.slice(BOOKSHELF_ROOT.length).replace(/\.epub$/i, '').toLocaleLowerCase();
    return base === needle || base.startsWith(`${needle} (`) || base.startsWith(`${needle}（`);
  });
}

function classifyTrash(file: VaultSummary, files: readonly VaultSummary[]): LegacyTrashReason | null {
  const path = file.path;
  if (isUmedaSystemPath(path)) return null;
  if (isSystemPath(path)) return 'legacy_system_doc';
  if (LEGACY_ROOT_FRAMEWORK_DOCS.has(path)) return 'legacy_framework_doc';
  if (path.endsWith('的替身')) return 'broken_finder_alias';

  const epubTitle = unpackedEpubTitle(path);
  if (epubTitle && hasMatchingIntactBook(epubTitle, files)) return 'unpacked_epub_duplicate';

  const meta = safeMetadata(file);
  if (path.startsWith('00_工作台/') && (meta.type === 'dashboard' || meta.type === 'daily_plan')) {
    return 'legacy_auto_dashboard';
  }
  if (path.startsWith('test/') && hasTag(meta, 'umeda-acceptance')) {
    return 'acceptance_fixture';
  }
  return null;
}

function classifyMove(file: VaultSummary): { to: string; reason: LegacyMoveReason } | null {
  const path = file.path;
  if (path.startsWith('10_收件箱/')) {
    return { to: `${MATERIALS_ROOT}${path.slice('10_收件箱/'.length)}`, reason: 'legacy_inbox' };
  }
  if (path.startsWith('11_原材料/书籍/') && /\.(pdf|epub)$/i.test(path)) {
    const fileName = path.slice('11_原材料/书籍/'.length);
    if (!fileName.includes('/')) return { to: `${BOOKSHELF_ROOT}${fileName}`, reason: 'legacy_book' };
  }
  if (path.startsWith('11_原材料/')) {
    return { to: `${MATERIALS_ROOT}${path.slice('11_原材料/'.length)}`, reason: 'legacy_material' };
  }
  if (path.startsWith('20_处理区/')) {
    return { to: `${MATERIALS_ROOT}${path.slice('20_处理区/'.length)}`, reason: 'legacy_processing' };
  }
  if (path.startsWith('22_知识库/')) {
    return { to: `${CARDS_ROOT}${path.slice('22_知识库/'.length)}`, reason: 'legacy_knowledge' };
  }
  if (path.startsWith('31_项目/')) {
    return { to: `${CARDS_ROOT}项目资料/${path.slice('31_项目/'.length)}`, reason: 'legacy_project_note' };
  }
  if (path.startsWith('00_工作台/')) {
    return { to: `${MATERIALS_ROOT}工作台/${path.slice('00_工作台/'.length)}`, reason: 'legacy_workbench_note' };
  }
  return null;
}

/**
 * Plans a reversible, identity-preserving convergence out of legacy numbered KOS folders.
 * - Active Umeda system files (`90_系统/umeda/`) are never touched.
 * - User documents move via `move` (keeping `documentId`, `aliases`, version history and
 *   reading records) without rewriting prose or overwriting an existing destination.
 * - Legacy framework templates, broken Finder aliases, duplicate unpacked EPUB trees,
 *   auto-generated legacy dashboards and acceptance fixtures are scheduled for recoverable
 *   soft-delete tombstones.
 */
export function planLegacyConvergence(input: {
  files: readonly VaultSummary[];
  pendingPaths?: Iterable<string>;
}): LegacyConvergencePlan {
  const pending = new Set(input.pendingPaths ?? []);
  const live = input.files.filter(file => !file.deleted);
  const reserved = new Set(live.map(file => file.path.toLocaleLowerCase()));
  const moves: LegacyConvergenceMove[] = [];
  const trashes: LegacyConvergenceTrash[] = [];
  const skipped: LegacyConvergenceSkip[] = [];

  for (const file of [...live].sort((a, b) => a.path.localeCompare(b.path))) {
    if (isUmedaSystemPath(file.path)) continue;

    const trashReason = classifyTrash(file, live);
    if (trashReason) {
      if (pending.has(file.path)) {
        skipped.push({ path: file.path, reason: 'pending_change' });
        continue;
      }
      if (!file.revision || file.revision < 1) {
        skipped.push({ path: file.path, reason: 'sync_required' });
        continue;
      }
      trashes.push({
        path: file.path,
        ...(file.documentId ? { documentId: file.documentId } : {}),
        revision: file.revision,
        hash: file.hash,
        reason: trashReason,
      });
      continue;
    }

    const planned = classifyMove(file);
    if (!planned) continue;
    if (pending.has(file.path) || pending.has(planned.to)) {
      skipped.push({ path: file.path, to: planned.to, reason: 'pending_change' });
      continue;
    }
    if (!file.revision || file.revision < 1 || !file.documentId) {
      skipped.push({ path: file.path, to: planned.to, reason: 'sync_required' });
      continue;
    }
    if (!isVaultPath(planned.to)) {
      skipped.push({ path: file.path, to: planned.to, reason: 'invalid_target' });
      continue;
    }
    const targetKey = planned.to.toLocaleLowerCase();
    if (reserved.has(targetKey)) {
      skipped.push({ path: file.path, to: planned.to, reason: 'target_conflict' });
      continue;
    }
    reserved.add(targetKey);
    moves.push({
      from: file.path,
      to: planned.to,
      documentId: file.documentId,
      revision: file.revision,
      hash: file.hash,
      reason: planned.reason,
    });
  }

  return { moves, trashes, skipped };
}
