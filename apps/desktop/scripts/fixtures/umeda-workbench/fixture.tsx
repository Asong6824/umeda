import { Routes, Route } from 'react-router-dom';
import { mountPage, subscription } from '../../ui-page/harness';
import { WorkbenchPage } from '../../../src/renderer/features/kos/KosPage';
import { WorkRoute } from '../../../src/renderer/features/work-management/WorkPage';
import type { WorkbenchSnapshot } from '@cindy/kos-workbench/library/model';
import type { WorkItem } from '@cindy/maker-shared/work-management';

void mountPage({
  route: '/workbench',
  host: ctx => {
    const prefs = new Map<string, unknown>();
    const items: WorkItem[] = ctx.case === 'empty' ? [] : Array.from({ length: 54 }, (_, index) => ({ schema_version: 1, id: `work-${index}`, kind: index < 2 ? index === 0 ? 'goal' : 'project' : 'task', title: index === 0 ? 'Build a lasting knowledge practice' : index === 1 ? 'Native workbench' : index === 2 ? 'Check that offline edits are retained' : index === 3 ? 'Waiting for a source document' : `Read and reflect ${index}`, description: 'The existing work detail owns editing and progress records.', status: index === 3 ? 'blocked' : index < 3 ? 'doing' : 'todo', project_ids: [], goal_ids: [], progress: index === 0 ? { percent: 35, basis: 'Reported milestone, not a verified completion score.' } : null, revision: 1, created_at: 1, updated_at: 1 }));
    const snapshot: WorkbenchSnapshot = { catalog: { vaults: [{ id: 'notes', name: 'Fixture notes' }], files: { notes: ctx.case === 'empty' ? [] : [{ path: 'cards/note.md', frontmatter: 'type: card\ncard_id: note\ntitle: A useful connection', excerpt: 'Knowledge and work share a place, not a second data store.', revision: 1, hash: null, size: 100, modifiedAt: Date.now(), deleted: false }] }, cursors: {}, updatedAt: Date.now() }, pending: [], loading: false, offline: ctx.case === 'error', error: null, conflicts: [], progress: 0 };
    return {
      kosLibrary: {
        available: async () => true, onState: subscription('library-state'),
        call: async (input: { command: string; args?: Record<string, unknown> }) => {
          const args = input.args ?? {};
          if (input.command === 'ready' || input.command === 'refresh') return { ok: true, result: snapshot };
          if (input.command === 'preference') return { ok: true, result: prefs.get(String(args.key)) ?? args.fallback };
          if (input.command === 'savePreference') { prefs.set(String(args.key), args.value); return { ok: true }; }
          if (input.command === 'readText') return { ok: true, result: '# A useful connection\n\nKnowledge and work share a place, not a second data store.' };
          if (input.command === 'history') return { ok: true, result: { files: [], more: false } };
          throw new Error('Unexpected library operation in read-only fixture');
        },
      },
      workManagement: {
        available: async () => true, onChanged: subscription('work-changed'),
        syncStatus: async () => ({ queued: 0, conflict_count: 0, last_contact: Date.now(), error: ctx.case === 'error' ? 'WORK_SYNC_UNAVAILABLE' : null, conflicts: [] }),
        execute: async (input: { operation: string; kind?: string; after?: string; id?: string; limit?: number }) => {
          if (ctx.case === 'error') throw new Error('WORK_UNAVAILABLE');
          if (input.operation === 'list') { const values = items.filter(item => item.kind === input.kind), start = Number(input.after ?? 0); return { ok: true, items: values.slice(start,start+50), next_after: values.length > start+50 ? String(start+50) : null }; }
          if (input.operation === 'get') return { ok: true, item: items.find(item => item.id === input.id), records: [], next_before_record: null };
          throw new Error('Unexpected work mutation');
        },
      },
    };
  },
  render: () => <Routes><Route path="/workbench" element={<WorkbenchPage />} /><Route path="/work" element={<WorkRoute />} /></Routes>,
});
