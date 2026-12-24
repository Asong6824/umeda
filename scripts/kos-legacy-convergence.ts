/**
 * Reversible, identity-preserving convergence runner for legacy numbered KOS vault folders.
 *
 * Usage:
 *   pnpm exec tsx scripts/kos-legacy-convergence.ts --mode plan --relay <url> --vault <id> [--manifest <path>]
 *   pnpm exec tsx scripts/kos-legacy-convergence.ts --mode apply --relay <url> --vault <id> --manifest <path> [--prune-mirror <dir>]
 *   pnpm exec tsx scripts/kos-legacy-convergence.ts --mode rollback --relay <url> --vault <id> --manifest <path>
 *
 * Never hardcodes personal endpoints, vault IDs or local user paths.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { VaultFile, VaultSummary } from '../packages/device-link/src/vaultSync';
import { planLegacyConvergence } from '../packages/kos-workbench/src/library/legacyConvergence';
import { LEGACY_NUMBERED_ROOTS } from '../packages/kos-workbench/src/library/paths';

type Mode = 'plan' | 'apply' | 'rollback';

interface AppliedMove {
  from: string;
  to: string;
  documentId?: string;
  beforeRevision: number;
  afterRevision: number;
  hash: string | null;
  reason: string;
}

interface AppliedTrash {
  path: string;
  documentId?: string;
  beforeRevision: number;
  tombstoneRevision: number;
  hash: string | null;
  reason: string;
}

interface ConvergenceManifest {
  version: 1;
  at: string;
  vaultId: string;
  moved: AppliedMove[];
  trashed: AppliedTrash[];
  failed: Array<{ action: 'move' | 'trash'; path: string; to?: string; error: string }>;
}

function arg(name: string, envKey?: string): string | undefined {
  const prefix = `--${name}=`;
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1] && !process.argv[idx + 1].startsWith('--')) return process.argv[idx + 1];
  const eq = process.argv.find(entry => entry.startsWith(prefix));
  if (eq) return eq.slice(prefix.length);
  return envKey ? process.env[envKey] : undefined;
}

async function requestJson<T>(baseUrl: string, routePath: string, method = 'GET', body?: string, headers: Record<string, string> = {}): Promise<T> {
  const url = baseUrl.replace(/\/+$/, '') + routePath;
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status} on ${method} ${routePath}: ${text.slice(0, 240)}`), { status: response.status });
  }
  return text ? JSON.parse(text) as T : (undefined as T);
}

async function fetchLiveFiles(baseUrl: string, vaultId: string): Promise<VaultSummary[]> {
  const byPath = new Map<string, VaultSummary>();
  let after = 0;
  for (;;) {
    const page = await requestJson<{ files: VaultSummary[]; cursor: number; more: boolean }>(
      baseUrl,
      `/api/vaults/${encodeURIComponent(vaultId)}/index?after=${after}&maxBytes=524288`,
    );
    for (const file of page.files) byPath.set(file.path, file);
    if (!page.more || page.cursor <= after) break;
    after = page.cursor;
  }
  return [...byPath.values()].filter(file => !file.deleted);
}

async function pruneEmptyLegacyDirs(rootDir: string): Promise<string[]> {
  const removed: string[] = [];
  const walk = async (dir: string, isTop: boolean): Promise<boolean> => {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); }
    catch { return false; }
    let empty = true;
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        const subEmpty = await walk(full, false);
        if (!subEmpty) empty = false;
      } else {
        empty = false;
      }
    }
    if (empty && !isTop) {
      try {
        await fs.rm(path.join(dir, '.DS_Store'), { force: true });
        await fs.rmdir(dir);
        removed.push(path.relative(rootDir, dir));
        return true;
      } catch {
        return false;
      }
    }
    return empty;
  };

  for (const legacyRoot of [...LEGACY_NUMBERED_ROOTS, 'test/']) {
    const folder = legacyRoot.replace(/\/$/, '');
    const full = path.join(rootDir, folder);
    try {
      const stat = await fs.stat(full);
      if (stat.isDirectory()) await walk(full, false);
    } catch { /* Folder absent. */ }
  }
  return removed;
}

async function main() {
  const mode = arg('mode', 'UMEDA_CONVERGENCE_MODE') as Mode | undefined;
  const baseUrl = arg('relay', 'UMEDA_RELAY_URL');
  const vaultId = arg('vault', 'UMEDA_VAULT_ID');
  const manifestPath = arg('manifest', 'UMEDA_CONVERGENCE_MANIFEST');
  const pruneMirror = arg('prune-mirror');

  if (!mode || !['plan', 'apply', 'rollback'].includes(mode) || !baseUrl || !vaultId) {
    console.error('Usage: --mode plan|apply|rollback --relay <url> --vault <id> [--manifest <path>] [--prune-mirror <dir>]');
    process.exit(1);
  }

  if (mode === 'rollback') {
    if (!manifestPath) throw new Error('--manifest is required for rollback');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as ConvergenceManifest;
    let restored = 0, movedBack = 0, failed = 0;
    for (const entry of [...manifest.trashed].reverse()) {
      try {
        await requestJson(
          baseUrl,
          `/api/vaults/${encodeURIComponent(vaultId)}/restore`,
          'PUT',
          JSON.stringify({ path: entry.path, revision: entry.beforeRevision, baseRevision: entry.tombstoneRevision }),
          { 'content-type': 'application/json' },
        );
        restored++;
      } catch (error) {
        failed++;
        console.error(`rollback restore failed [${entry.path}]:`, error instanceof Error ? error.message : String(error));
      }
    }
    for (const entry of [...manifest.moved].reverse()) {
      try {
        await requestJson(
          baseUrl,
          `/api/vaults/${encodeURIComponent(vaultId)}/move`,
          'PUT',
          JSON.stringify({ path: entry.to, to: entry.from, baseRevision: entry.afterRevision }),
          { 'content-type': 'application/json' },
        );
        movedBack++;
      } catch (error) {
        failed++;
        console.error(`rollback move failed [${entry.to} -> ${entry.from}]:`, error instanceof Error ? error.message : String(error));
      }
    }
    console.log(JSON.stringify({ mode, restored, movedBack, failed }, null, 2));
    return;
  }

  const files = await fetchLiveFiles(baseUrl, vaultId);
  const plan = planLegacyConvergence({ files });

  const summarize = <T extends { reason: string }>(items: T[]) => {
    const counts: Record<string, number> = {};
    for (const item of items) counts[item.reason] = (counts[item.reason] ?? 0) + 1;
    return counts;
  };

  if (mode === 'plan') {
    console.log(JSON.stringify({
      mode,
      vaultId,
      totalLiveFiles: files.length,
      movesCount: plan.moves.length,
      movesByReason: summarize(plan.moves),
      trashesCount: plan.trashes.length,
      trashesByReason: summarize(plan.trashes),
      skippedCount: plan.skipped.length,
      skipped: plan.skipped,
      sampleMoves: plan.moves.slice(0, 12).map(m => `${m.from} -> ${m.to}`),
      sampleTrashes: plan.trashes.slice(0, 12).map(t => `${t.path} (${t.reason})`),
    }, null, 2));
    return;
  }

  if (!manifestPath) throw new Error('--manifest is required for apply');
  const manifest: ConvergenceManifest = {
    version: 1,
    at: new Date().toISOString(),
    vaultId,
    moved: [],
    trashed: [],
    failed: [],
  };

  // Persist manifest incrementally so rollback remains possible even if interrupted mid-run.
  const saveManifest = async () => {
    await fs.mkdir(path.dirname(manifestPath), { recursive: true });
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
  };

  for (const move of plan.moves) {
    try {
      const receipt = await requestJson<{ files: VaultFile[] }>(
        baseUrl,
        `/api/vaults/${encodeURIComponent(vaultId)}/move`,
        'PUT',
        JSON.stringify({ path: move.from, to: move.to, baseRevision: move.revision }),
        { 'content-type': 'application/json' },
      );
      const moved = receipt.files.find(f => f.path === move.to && !f.deleted);
      if (!moved) throw new Error('MOVE_RECEIPT_MISSING_TARGET');
      manifest.moved.push({
        from: move.from,
        to: move.to,
        documentId: moved.documentId ?? move.documentId,
        beforeRevision: move.revision,
        afterRevision: moved.revision,
        hash: moved.hash,
        reason: move.reason,
      });
    } catch (error) {
      manifest.failed.push({
        action: 'move',
        path: move.from,
        to: move.to,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await saveManifest();

  for (const trash of plan.trashes) {
    try {
      const deleted = await requestJson<VaultFile>(
        baseUrl,
        `/api/vaults/${encodeURIComponent(vaultId)}/file?path=${encodeURIComponent(trash.path)}`,
        'DELETE',
        undefined,
        { 'x-vault-base-revision': String(trash.revision) },
      );
      if (!deleted || deleted.deleted !== true) throw new Error('DELETE_RECEIPT_INVALID');
      manifest.trashed.push({
        path: trash.path,
        documentId: deleted.documentId ?? trash.documentId,
        beforeRevision: trash.revision,
        tombstoneRevision: deleted.revision,
        hash: trash.hash,
        reason: trash.reason,
      });
    } catch (error) {
      manifest.failed.push({
        action: 'trash',
        path: trash.path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  await saveManifest();

  const prunedDirs = pruneMirror ? await pruneEmptyLegacyDirs(pruneMirror) : [];
  console.log(JSON.stringify({
    mode,
    vaultId,
    moved: manifest.moved.length,
    trashed: manifest.trashed.length,
    failed: manifest.failed.length,
    skipped: plan.skipped.length,
    manifestPath,
    prunedDirs,
    ...(manifest.failed.length ? { errors: manifest.failed.slice(0, 10) } : {}),
  }, null, 2));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
