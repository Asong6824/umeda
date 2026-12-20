/** Personal Umeda business data. Independent of execution Session and model context. */
export type WorkItemKind = 'goal' | 'project' | 'task';
export type WorkItemStatus = 'todo' | 'doing' | 'done' | 'blocked' | 'cancelled';
export interface WorkProgress { percent: number; basis: string; recorded_at?: number }
/** Stable cross-boundary link to a KOS/Bookshelf document. */
export interface WorkKnowledgeLink {
  vault_id: string;
  document_id?: string;
  path: string;
  title?: string;
}
export interface WorkTrashedParent {
  id: string;
  kind: 'project' | 'goal';
  title: string;
  deleted_at: number;
}
export interface WorkItemFields {
  title: string;
  description: string;
  status: WorkItemStatus;
  project_ids: string[];
  goal_ids: string[];
  progress: WorkProgress | null;
  knowledge_links?: WorkKnowledgeLink[];
}
export interface WorkItem extends WorkItemFields {
  schema_version: 1;
  id: string;
  kind: WorkItemKind;
  revision: number;
  created_at: number;
  updated_at: number;
  /** Soft-delete timestamp (ms). Null/absent means active; non-null means in Trash. */
  deleted_at?: number | null;
}
export interface WorkItemChange extends Partial<WorkItemFields> {
  id: string;
  expected_revision: number;
  /** True moves the item into Trash (sets deleted_at=now); false restores it (clears deleted_at). */
  trashed?: boolean;
}
export interface WorkVerification {
  description: string;
  outcome: 'reported_passed' | 'reported_failed' | 'not_run' | 'unknown';
  evidence?: string;
}
export type WorkManagementRequest =
  | { operation: 'sync_status' }
  | { operation: 'sync_conflict'; request_id: string }
  | { operation: 'sync_resolve'; request_id: string; choice: 'local' | 'remote' }
  | {
      operation: 'list';
      kind?: WorkItemKind;
      query?: string;
      project_id?: string;
      goal_id?: string;
      trashed?: boolean;
      knowledge_vault_id?: string;
      knowledge_document_id?: string;
      knowledge_path?: string;
      after?: string;
      limit?: number;
    }
  | { operation: 'get'; id: string; before_record?: number }
  | { operation: 'activity'; since: number; until?: number; limit?: number }
  | { operation: 'timeline'; since: number; until?: number; limit?: number }
  | { operation: 'record'; request_id: string }
  | { operation: 'create'; request_id: string; kind: WorkItemKind; title: string; description?: string; project_ids?: string[]; goal_ids?: string[]; knowledge_links?: WorkKnowledgeLink[] }
  | { operation: 'update'; request_id: string; summary: string; changes: WorkItemChange[]; verification?: WorkVerification[]; recorded_at?: number }
  | { operation: 'purge'; request_id: string; item_ids?: string[]; all?: boolean };
export type WorkManagementActor = { kind?: 'agent_report'; session_id: string; epoch: number; agent_kind: string } | { kind: 'user' };
export interface WorkManagementTransaction {
  request: WorkManagementRequest;
  actor: WorkManagementActor;
  created_id: string;
  now: number;
}

export type WorkItemSummary = Pick<WorkItem, 'id' | 'kind' | 'title' | 'status' | 'revision' | 'progress'>
  & Partial<Pick<WorkItem, 'project_ids' | 'goal_ids' | 'deleted_at' | 'knowledge_links'>>
  & { trashed_parents?: WorkTrashedParent[] };
export interface WorkRecordSummary {
  sequence: number;
  request_id: string;
  summary: string;
  created_at: number;
  recorded_at?: number;
  progress?: WorkProgress;
  actor: WorkManagementActor;
  verification_count: number;
  operation?: 'create' | 'update' | 'purge';
  created_title?: string;
}
export interface WorkProgressRecord {
  schema_version: 1;
  request_id: string;
  operation?: 'create' | 'update' | 'purge';
  summary: string;
  created_at: number;
  recorded_at?: number;
  actor: WorkManagementActor;
  item_ids: string[];
  purged_ids?: string[];
  changes: { before: WorkItem | null; after: WorkItem; progress?: WorkProgress }[];
  verification: WorkVerification[];
}
export type WorkActivityActor = 'user' | 'agent';
/** Read-only activity projection for dashboards: one small row per progress record, never full before/after blobs. */
export interface WorkActivityEntry {
  sequence: number;
  created_at: number;
  operation: 'create' | 'update';
  actor: WorkActivityActor;
  /** Items touched by this record, including pure text edits. */
  changed_items: number;
  /** Items created by this record (before === null). */
  created_items: number;
  /** Status transitions into 'done' — an event count; reopening and re-completing counts again. */
  completed: number;
  /** Status transitions into 'cancelled'. */
  cancelled: number;
  verification: Record<'reported_passed' | 'reported_failed' | 'not_run' | 'unknown', number>;
}
export interface WorkActivityStagnantItem {
  id: string;
  kind: WorkItemKind;
  title: string;
  status: 'doing' | 'blocked';
  updated_at: number;
}
export interface WorkActivitySummary {
  /** Newest first; cut by limit and by a response byte budget. */
  records: WorkActivityEntry[];
  /** true when limit or the byte budget dropped older records. */
  truncated: boolean;
  /** doing/blocked items, least recently updated first; capped. */
  stagnation: WorkActivityStagnantItem[];
}
/** One row per business item inside the window, plus the projects and goals it links to for context. */
export interface WorkTimelineItem {
  id: string;
  kind: WorkItemKind;
  title: string;
  status: WorkItemStatus;
  revision: number;
  progress: WorkProgress | null;
  project_ids: string[];
  goal_ids: string[];
  created_at: number;
  updated_at: number;
}
/** One small row per progress record that touched an item, never the full record body or its before/after blobs. */
export interface WorkTimelineEvent {
  sequence: number;
  created_at: number;
  recorded_at?: number;
  actor: WorkActivityActor;
  item_ids: string[];
  /** Bounded one-line summary snippet for hover preview (omitted when absent). */
  summary?: string;
  /** Engine identifier when actor is 'agent' (e.g. codex, claude). */
  agent_kind?: string;
}
export interface WorkTimeline {
  /** Oldest first; cut by limit and by a response byte budget. */
  items: WorkTimelineItem[];
  /** Newest first; cut by a record cap and by a response byte budget. */
  events: WorkTimelineEvent[];
  /** true when any cap dropped items or records; the view must say older work is not covered. */
  truncated: boolean;
}
export interface WorkManagementResponse {
  ok?: boolean;
  errorCode?: string;
  hint?: string;
  items?: WorkItemSummary[];
  item?: WorkItem;
  records?: WorkRecordSummary[];
  activity?: WorkActivitySummary;
  timeline?: WorkTimeline;
  record?: WorkProgressRecord;
  /** Populated on `get` when the item references a project or goal currently in Trash. */
  trashed_parents?: WorkTrashedParent[];
  /** Populated on `purge` with the permanently removed item IDs. */
  purged_ids?: string[];
  next_after?: string | null;
  next_before_record?: number | null;
  recorded_item_ids?: string[];
  request_id?: string;
  status?: string;
}
export interface WorkOwnerStamp { dataOwnerId: string | null; ownerGeneration: number }
export interface WorkManagementApi {
  syncConflict?(requestId: string, owner: WorkOwnerStamp): Promise<import('./workReplication').WorkConflict>;
  syncStatus?(owner: WorkOwnerStamp): Promise<import('./workReplication').WorkSyncStatus>;
  resolveSync?(requestId: string, choice: 'local' | 'remote', owner: WorkOwnerStamp): Promise<void>;
  available(owner: WorkOwnerStamp): Promise<boolean>;
  execute(request: WorkManagementRequest, owner: WorkOwnerStamp): Promise<WorkManagementResponse>;
  onChanged(listener: (owner: WorkOwnerStamp) => void): () => void;
}
export const WORK_MANAGEMENT_CHANNEL = 'umeda-work:execute';
export const WORK_MANAGEMENT_AVAILABLE = 'umeda-work:available';
export const WORK_MANAGEMENT_CHANGED = 'umeda-work:changed';

export const WORK_SYNC_STATUS_CHANNEL = 'umeda-work:sync-status';
export const WORK_SYNC_RESOLVE_CHANNEL = 'umeda-work:sync-resolve';

/** Compatibility projection for the first KOS snapshot import. Never rewrites stored data. */
export function splitWorkDescription(description: string): { body: string; metadataSuffix: string } {
  const footer = /\n\n---\nKOS 导入来源：[^\n]+\n原始状态：[^\n]+\n以下保留原始元数据；当前业务状态以 Umeda 为准，不自动回写原文档。\n\n```yaml\n[\s\S]*\n```\n?$/.exec(description);
  return footer ? { body: description.slice(0, footer.index), metadataSuffix: footer[0] } : { body: description, metadataSuffix: '' };
}

export const WORK_SYNC_CONFLICT_CHANNEL = 'umeda-work:sync-conflict';
