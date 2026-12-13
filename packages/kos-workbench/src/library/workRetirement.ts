import type { VaultSummary } from '@cindy/device-link';
import { splitMarkdown } from '../documents';
import { isLegacyWorkPath, isSystemPath } from './paths';

/** One application-level work item as the retirement gate sees it. */
export interface WorkRetirementItem { id: string; kind: string; title: string; description: string }
export interface WorkRetirementEntry { path: string; documentId?: string; revision: number; hash: string | null; workItemId: string; kind: string; title: string }
export type WorkRetirementSkipReason = 'not_work_object' | 'body_not_preserved' | 'ambiguous_source' | 'pending_change' | 'unreadable';
export interface WorkRetirementSkip { path: string; reason: WorkRetirementSkipReason }
export interface WorkRetirementPlan { retire: WorkRetirementEntry[]; keep: WorkRetirementSkip[] }

const IMPORT_SOURCE = /^KOS 导入来源：(.+)$/m;
/** The work service records where an imported item came from; that line is the only link back. */
export function workImportSource(description: string): string | null {
  const source = IMPORT_SOURCE.exec(description)?.[1].trim();
  return source ? source : null;
}

/**
 * Decides which legacy work documents may leave the vault. A document is retired only when
 * exactly one work item claims it as its import source and that item still contains the
 * document body verbatim; everything else stays, including notes that merely live in a
 * project folder.
 */
export async function planWorkRetirement(input: {
  files: VaultSummary[];
  items: WorkRetirementItem[];
  pendingPaths?: Iterable<string>;
  readText: (file: VaultSummary) => Promise<string>;
}): Promise<WorkRetirementPlan> {
  const pending = new Set(input.pendingPaths ?? []);
  const bySource = new Map<string, WorkRetirementItem[]>();
  for (const item of input.items) {
    const source = workImportSource(item.description);
    if (source) bySource.set(source, [...(bySource.get(source) ?? []), item]);
  }
  const retire: WorkRetirementEntry[] = [], keep: WorkRetirementSkip[] = [];
  for (const file of input.files) {
    if (file.deleted || isSystemPath(file.path) || !isLegacyWorkPath(file.path) || !/\.md$/i.test(file.path)) continue;
    if (pending.has(file.path)) { keep.push({ path: file.path, reason: 'pending_change' }); continue; }
    const owners = bySource.get(file.path) ?? bySource.get(file.path.replace(/\.md$/i, '')) ?? [];
    if (!owners.length) { keep.push({ path: file.path, reason: 'not_work_object' }); continue; }
    if (owners.length > 1) { keep.push({ path: file.path, reason: 'ambiguous_source' }); continue; }
    const [item] = owners;
    let body: string;
    try { body = splitMarkdown(await input.readText(file)).body.trim(); }
    catch { keep.push({ path: file.path, reason: 'unreadable' }); continue; }
    // An empty document proves nothing about the copy; only a verbatim body does.
    if (!body || !item.description.includes(body)) { keep.push({ path: file.path, reason: 'body_not_preserved' }); continue; }
    retire.push({ path: file.path, ...(file.documentId ? { documentId: file.documentId } : {}), revision: file.revision, hash: file.hash, workItemId: item.id, kind: item.kind, title: item.title });
  }
  return { retire, keep };
}
