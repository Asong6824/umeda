import path from 'node:path';
import { app } from 'electron';
import type { WorkManagementRequest } from '@cindy/maker-shared/work-management';
import type { WorkRetirementItem } from '@cindy/kos-workbench/library/workRetirement';
import { executeWorkManagementRequest, isWorkManagementAvailable } from '../work-management/service';
import { createLogger } from '../logger';
import type { KosLibrary } from './host';
import { runLegacyWorkRetirement, type LegacyWorkRetirementMode } from './retire-legacy-work';

const log = createLogger('kos-library');
const MANIFEST = 'legacy-work-retirement.json';

async function work(request: WorkManagementRequest): Promise<Record<string, unknown>> {
  const reply = await executeWorkManagementRequest({ kind: 'user' }, request) as Record<string, unknown>;
  if (reply.ok === false) throw new Error(String(reply.errorCode ?? 'WORK_READ_FAILED'));
  return reply;
}

/** Every work item with its description, because the import source line lives in the body. */
async function readWorkItems(): Promise<WorkRetirementItem[]> {
  const items: WorkRetirementItem[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await work({ operation: 'list', limit: 50, ...(after ? { after } : {}) }) as { items?: Array<{ id: string }>; next_after?: string | null };
    const rows = page.items ?? [];
    for (const row of rows) {
      const detail = await work({ operation: 'get', id: row.id }) as { item?: WorkRetirementItem };
      if (detail.item) items.push({ id: detail.item.id, kind: detail.item.kind, title: detail.item.title, description: detail.item.description });
    }
    if (!rows.length || !page.next_after) return items;
    after = page.next_after;
  }
}

/** Env-gated entry: the owner runs the retirement by launching the app with UMEDA_KOS_RETIRE_WORK. */
export function startLegacyWorkRetirement(library: KosLibrary): void {
  const mode = process.env.UMEDA_KOS_RETIRE_WORK;
  if (mode !== 'plan' && mode !== 'apply' && mode !== 'rollback') return;
  void (async () => {
    if (mode !== 'rollback' && !isWorkManagementAvailable()) { log.warn('legacy work retirement skipped: work service unavailable'); return; }
    const result = await runLegacyWorkRetirement({ host: library, mode, readItems: readWorkItems, manifestFile: path.join(app.getPath('userData'), 'kos-library', MANIFEST) });
    log.info('legacy work retirement finished', { mode, ...result });
  })().catch(error => log.warn('legacy work retirement failed', { code: error instanceof Error ? error.message : 'RETIREMENT_FAILED' }));
}
