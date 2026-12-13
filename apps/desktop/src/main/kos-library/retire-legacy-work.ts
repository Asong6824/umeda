import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LibraryService } from '@cindy/kos-workbench/library/service';
import type { WorkRetirementItem } from '@cindy/kos-workbench/library/workRetirement';

export type LegacyWorkRetirementMode = 'plan' | 'apply' | 'rollback';
interface RetiredEntry { vaultId: string; path: string; revision: number; tombstoneRevision: number; workItemId: string; kind: string }
interface Manifest { at: string; entries: RetiredEntry[] }

export interface RetirementHost {
  call(input: unknown): Promise<unknown>;
  service: Pick<LibraryService, 'getSnapshot'>;
}
export interface LegacyWorkRetirementResult { planned: number; kept: number; retired: number; failed: number; restored: number }

/**
 * One-shot owner maintenance for legacy goal / project / task documents. `plan` only reads,
 * `apply` retires the documents the work service already holds and records what a `rollback`
 * needs, `rollback` restores every recorded document from its version history. Counts only:
 * paths and bodies stay in the vault and in the manifest file, never in logs.
 */
export async function runLegacyWorkRetirement(input: {
  host: RetirementHost;
  mode: LegacyWorkRetirementMode;
  readItems: () => Promise<WorkRetirementItem[]>;
  manifestFile: string;
}): Promise<LegacyWorkRetirementResult> {
  const { host, mode, manifestFile } = input;
  const result: LegacyWorkRetirementResult = { planned: 0, kept: 0, retired: 0, failed: 0, restored: 0 };
  if (mode === 'rollback') {
    const manifest = JSON.parse(await readFile(manifestFile, 'utf8')) as Manifest;
    for (const entry of manifest.entries) {
      try {
        await host.call({ command: 'restore', args: { vaultId: entry.vaultId, path: entry.path, revision: entry.revision, baseRevision: entry.tombstoneRevision } });
        result.restored += 1;
      } catch { result.failed += 1; }
    }
    return result;
  }
  const items = await input.readItems();
  const entries: RetiredEntry[] = [];
  for (const vault of host.service.getSnapshot().catalog.vaults) {
    const reply = await host.call({ command: 'retireWorkDocuments', args: { vaultId: vault.id, items, apply: mode === 'apply' } }) as {
      result: { plan: { retire: unknown[]; keep: unknown[] }; retired: Array<Omit<RetiredEntry, 'vaultId'>>; failed: unknown[] };
    };
    result.planned += reply.result.plan.retire.length;
    result.kept += reply.result.plan.keep.length;
    result.retired += reply.result.retired.length;
    result.failed += reply.result.failed.length;
    entries.push(...reply.result.retired.map(entry => ({ ...entry, vaultId: vault.id })));
  }
  if (!entries.length) return result;
  await mkdir(path.dirname(manifestFile), { recursive: true });
  await writeFile(manifestFile, JSON.stringify({ at: new Date().toISOString(), entries } satisfies Manifest, null, 2));
  return result;
}
