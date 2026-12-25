import type { WorkItem, WorkItemFields, WorkKnowledgeLink, WorkManagementTransaction, WorkProgress, WorkTrashedParent } from './workManagement';

/** Small synchronous SQLite port: desktop worker, Cloudflare SQLite and native SQLite adapters. */
export interface WorkSqlDatabase {
  prepare(sql: string): { get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[]; run(...params: unknown[]): unknown };
  transaction<T>(operation: () => T): () => T;
}

/** Self-contained so the existing desktop inline-worker fallback can embed it. */
export function runWorkStore(db: WorkSqlDatabase, input: WorkManagementTransaction): Record<string, unknown> {
  const byteLength = (value: string): number => {
    let size = 0;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code <= 0x7f) size += 1;
      else if (code <= 0x7ff) size += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { size += 4; i++; }
        else size += 3;
      } else size += 3;
    }
    return size;
  };
  const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
  const object = (value: unknown, keys: string[]): Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) return fail('WORK_INVALID_INPUT');
    return value as Record<string, unknown>;
  };
  const text = (value: unknown, max: number, nonempty = true): string => {
    if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim())) return fail('WORK_INVALID_INPUT');
    return nonempty ? value.trim() : value;
  };
  const id = (value: unknown): string => { const next = text(value, 128); return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(next) ? next : fail('WORK_INVALID_INPUT'); };
  const ids = (value: unknown): string[] => {
    if (!Array.isArray(value) || value.length > 20) return fail('WORK_INVALID_INPUT');
    return [...new Set(value.map(id))].sort();
  };
  const integer = (value: unknown, min = 0): number => Number.isSafeInteger(value) && Number(value) >= min ? Number(value) : fail('WORK_INVALID_INPUT');
  const knowledgeLinks = (value: unknown): WorkKnowledgeLink[] => {
    if (!Array.isArray(value) || value.length > 40) return fail('WORK_INVALID_INPUT');
    const seen = new Set<string>(), out: WorkKnowledgeLink[] = [];
    for (const entry of value) {
      const raw = object(entry, ['vault_id', 'document_id', 'path', 'title']);
      const vault_id = id(raw.vault_id);
      const path = text(raw.path, 1024);
      if (path.startsWith('/') || path.includes('..') || /[\u0000-\u001f\u007f]/.test(path)) return fail('WORK_INVALID_INPUT');
      const document_id = raw.document_id === undefined ? undefined : text(raw.document_id, 256);
      const title = raw.title === undefined ? undefined : text(raw.title, 300);
      const key = `${vault_id}\0${document_id ?? `path:${path}`}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ vault_id, path, ...(document_id ? { document_id } : {}), ...(title ? { title } : {}) });
    }
    return out.sort((a, b) => `${a.vault_id}\0${a.path}`.localeCompare(`${b.vault_id}\0${b.path}`));
  };
  const fields = (raw: Record<string, unknown>): Partial<WorkItemFields> & { trashed?: boolean } => {
    const result: Partial<WorkItemFields> & { trashed?: boolean } = {};
    if (raw.title !== undefined) result.title = text(raw.title, 300);
    if (raw.description !== undefined) result.description = text(raw.description, 8000, false);
    if (raw.status !== undefined) {
      if (typeof raw.status !== 'string' || !['todo', 'doing', 'done', 'blocked', 'cancelled'].includes(raw.status)) fail('WORK_INVALID_INPUT');
      result.status = raw.status as WorkItemFields['status'];
    }
    if (raw.project_ids !== undefined) result.project_ids = ids(raw.project_ids);
    if (raw.goal_ids !== undefined) result.goal_ids = ids(raw.goal_ids);
    if (raw.knowledge_links !== undefined) result.knowledge_links = knowledgeLinks(raw.knowledge_links);
    if (raw.trashed !== undefined) {
      if (typeof raw.trashed !== 'boolean') return fail('WORK_INVALID_INPUT');
      result.trashed = raw.trashed;
    }
    if (raw.progress !== undefined) {
      if (raw.progress === null) result.progress = null;
      else {
        const p = object(raw.progress, ['percent', 'basis']);
        if (typeof p.percent !== 'number' || !Number.isFinite(p.percent) || p.percent < 0 || p.percent > 100) fail('WORK_INVALID_INPUT');
        result.progress = { percent: p.percent as number, basis: text(p.basis, 2000) };
      }
    }
    return result;
  };
  const request = input.request;
  if (!request || byteLength(JSON.stringify(request)) > 64 * 1024) fail('WORK_INVALID_INPUT');
  const actor = input.actor?.kind === 'user' ? { kind: 'user' as const }
    : { kind: 'agent_report' as const, session_id: text(input.actor?.session_id, 512), epoch: integer(input.actor?.epoch), agent_kind: text(input.actor?.agent_kind, 80) };
  const now = integer(input.now), createdId = id(input.created_id);
  const item = (itemId: string): WorkItem => {
    const row = db.prepare('SELECT data FROM umeda_work_items WHERE id=?').get(itemId) as { data: string } | undefined;
    if (!row) return fail('WORK_NOT_FOUND');
    let value: WorkItem;
    try { value = JSON.parse(row.data) as WorkItem; } catch { return fail('WORK_DATA_UNREADABLE'); }
    if (value.schema_version !== 1 || value.id !== itemId) return fail('WORK_DATA_UNREADABLE');
    return value;
  };
  const isTrashed = (value: WorkItem): boolean => typeof value.deleted_at === 'number' && Number.isFinite(value.deleted_at);
  const effectiveExpr = "COALESCE(json_extract(COALESCE(c.data,r.data),'$.recorded_at'),r.created_at)";
  const timestamp = (value: unknown): number => {
    const parsed = integer(value, 1);
    return parsed <= 8_640_000_000_000_000 ? parsed : fail('WORK_INVALID_INPUT');
  };
  const loadTrashedParentsMap = (parentIds: Iterable<string>): Map<string, WorkTrashedParent> => {
    const idList = [...new Set(parentIds)];
    const map = new Map<string, WorkTrashedParent>();
    for (let offset = 0; offset < idList.length; offset += 500) {
      const chunk = idList.slice(offset, offset + 500);
      const rows = db.prepare(`SELECT data FROM umeda_work_items WHERE id IN (${chunk.map(() => '?').join(',')}) AND json_extract(data,'$.deleted_at') IS NOT NULL`).all(...chunk) as { data: string }[];
      for (const row of rows) {
        try {
          const parent = JSON.parse(row.data) as WorkItem;
          if ((parent.kind !== 'project' && parent.kind !== 'goal') || !isTrashed(parent)) continue;
          map.set(parent.id, { id: parent.id, kind: parent.kind, title: parent.title, deleted_at: parent.deleted_at as number });
        } catch { /* ignore unreadable parent */ }
      }
    }
    return map;
  };
  const pickTrashedParents = (value: WorkItem, lookup: Map<string, WorkTrashedParent>): WorkTrashedParent[] => {
    if (!lookup.size || (!value.project_ids.length && !value.goal_ids.length)) return [];
    const matched: WorkTrashedParent[] = [];
    const seen = new Set<string>();
    for (const parentId of [...value.project_ids, ...value.goal_ids]) {
      if (seen.has(parentId)) continue;
      seen.add(parentId);
      const parent = lookup.get(parentId);
      if (parent) matched.push(parent);
    }
    return matched.length > 1 ? matched.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) : matched;
  };
  const trashedParentsOf = (value: WorkItem): WorkTrashedParent[] => {
    const parentIds = [...value.project_ids, ...value.goal_ids];
    if (!parentIds.length) return [];
    return pickTrashedParents(value, loadTrashedParentsMap(parentIds));
  };
  return db.transaction(() => {
    if (request.operation === 'list') {
      object(request, ['operation', 'kind', 'query', 'project_id', 'goal_id', 'trashed', 'knowledge_vault_id', 'knowledge_document_id', 'knowledge_path', 'after', 'limit']);
      const params: unknown[] = [], where: string[] = [];
      if (request.trashed !== undefined && typeof request.trashed !== 'boolean') fail('WORK_INVALID_INPUT');
      where.push(request.trashed === true ? "json_extract(umeda_work_items.data,'$.deleted_at') IS NOT NULL" : "json_extract(umeda_work_items.data,'$.deleted_at') IS NULL");
      if (request.kind !== undefined) {
        if (!['goal', 'project', 'task'].includes(request.kind)) fail('WORK_INVALID_INPUT');
        where.push('kind=?'); params.push(request.kind);
      }
      if (request.query !== undefined) { where.push("title LIKE ? ESCAPE '\\'"); params.push(`%${text(request.query, 200, false).replace(/[\\%_]/g, '\\$&')}%`); }
      for (const key of ['project_id', 'goal_id'] as const) if (request[key] !== undefined) {
        const value = id(request[key]);
        if (key === 'goal_id') {
          where.push("(EXISTS(SELECT 1 FROM json_each(umeda_work_items.data,'$.goal_ids') WHERE value=?) OR EXISTS(SELECT 1 FROM json_each(umeda_work_items.data,'$.project_ids') link JOIN umeda_work_items p ON p.id=link.value JOIN json_each(p.data,'$.goal_ids') goal WHERE p.kind='project' AND goal.value=?))");
          params.push(value, value);
        } else { where.push("EXISTS(SELECT 1 FROM json_each(data,'$.project_ids') WHERE value=?)"); params.push(value); }
      }
      if (request.knowledge_vault_id !== undefined || request.knowledge_document_id !== undefined || request.knowledge_path !== undefined) {
        if (request.knowledge_vault_id === undefined || (request.knowledge_document_id === undefined && request.knowledge_path === undefined)) fail('WORK_INVALID_INPUT');
        const vaultId = id(request.knowledge_vault_id);
        const docId = request.knowledge_document_id === undefined ? null : text(request.knowledge_document_id, 256);
        const docPath = request.knowledge_path === undefined ? null : text(request.knowledge_path, 1024);
        if (docId && docPath) {
          where.push("EXISTS(SELECT 1 FROM json_each(umeda_work_items.data,'$.knowledge_links') l WHERE json_extract(l.value,'$.vault_id')=? AND (json_extract(l.value,'$.document_id')=? OR json_extract(l.value,'$.path')=?))");
          params.push(vaultId, docId, docPath);
        } else if (docId) {
          where.push("EXISTS(SELECT 1 FROM json_each(umeda_work_items.data,'$.knowledge_links') l WHERE json_extract(l.value,'$.vault_id')=? AND json_extract(l.value,'$.document_id')=?)");
          params.push(vaultId, docId);
        } else {
          where.push("EXISTS(SELECT 1 FROM json_each(umeda_work_items.data,'$.knowledge_links') l WHERE json_extract(l.value,'$.vault_id')=? AND json_extract(l.value,'$.path')=?)");
          params.push(vaultId, docPath);
        }
      }
      if (request.after !== undefined) { where.push('id>?'); params.push(id(request.after)); }
      const limit = request.limit === undefined ? 20 : integer(request.limit, 1);
      if (limit > 50) fail('WORK_INVALID_INPUT');
      const rows = db.prepare(`SELECT data FROM umeda_work_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ?`).all(...params, limit + 1) as { data: string }[];
      const parsedRows = rows.slice(0, limit).map(row => JSON.parse(row.data) as WorkItem);
      let trashedLookup: Map<string, WorkTrashedParent> | null = null;
      if (request.trashed !== true && parsedRows.length) {
        const allParentIds: string[] = [];
        for (const v of parsedRows) {
          for (const pid of v.project_ids) allParentIds.push(pid);
          for (const gid of v.goal_ids) allParentIds.push(gid);
        }
        if (allParentIds.length) trashedLookup = loadTrashedParentsMap(allParentIds);
      }
      const items: Record<string, unknown>[] = [];
      let itemsBytes = 2; // "[]"
      for (const v of parsedRows) {
        const trashedParents = trashedLookup ? pickTrashedParents(v, trashedLookup) : [];
        const summary = {
          id: v.id, kind: v.kind, title: v.title, status: v.status, revision: v.revision, progress: v.progress,
          project_ids: v.project_ids, goal_ids: v.goal_ids,
          ...(isTrashed(v) ? { deleted_at: v.deleted_at } : {}),
          ...(v.knowledge_links?.length ? { knowledge_links: v.knowledge_links } : {}),
          ...(trashedParents.length ? { trashed_parents: trashedParents } : {}),
        };
        const entryBytes = byteLength(JSON.stringify(summary));
        const nextBytes = itemsBytes + (items.length ? 1 : 0) + entryBytes;
        if (items.length && nextBytes > 48 * 1024) break;
        items.push(summary);
        itemsBytes = nextBytes;
      }
      return { items, next_after: rows.length > items.length ? items.at(-1)?.id : null, scope: 'application', sync_status: 'local_saved' };
    }
    if (request.operation === 'get') {
      object(request, ['operation', 'id', 'before_record']);
      const value = item(id(request.id));
      let rows: { sequence: number; data: string }[];
      if (request.before_record === undefined) {
        rows = db.prepare(`SELECT r.sequence,COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id JOIN umeda_work_record_items i ON i.request_id=r.request_id WHERE i.item_id=? ORDER BY ${effectiveExpr} DESC, r.sequence DESC LIMIT 6`).all(value.id) as { sequence: number; data: string }[];
      } else {
        const before = integer(request.before_record, 1);
        const anchor = db.prepare(`SELECT ${effectiveExpr} effective_at FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id WHERE r.sequence=?`).get(before) as { effective_at: number } | undefined;
        rows = anchor
          ? db.prepare(`SELECT r.sequence,COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id JOIN umeda_work_record_items i ON i.request_id=r.request_id WHERE i.item_id=? AND (${effectiveExpr}<? OR (${effectiveExpr}=? AND r.sequence<?)) ORDER BY ${effectiveExpr} DESC, r.sequence DESC LIMIT 6`).all(value.id, anchor.effective_at, anchor.effective_at, before) as { sequence: number; data: string }[]
          : db.prepare(`SELECT r.sequence,COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id JOIN umeda_work_record_items i ON i.request_id=r.request_id WHERE i.item_id=? AND r.sequence<? ORDER BY ${effectiveExpr} DESC, r.sequence DESC LIMIT 6`).all(value.id, before) as { sequence: number; data: string }[];
      }
      const records: Record<string, unknown>[] = [];
      let payloadBytes = byteLength(JSON.stringify({ item: value, records: [] }));
      for (const row of rows.slice(0, 5)) {
        const r = JSON.parse(row.data);
        const operation = r.operation ?? (r.changes.every((change: { before: unknown }) => change.before === null) ? 'create' : 'update');
        const ownChange = Array.isArray(r.changes) ? r.changes.find((change: { after?: { id?: string } }) => change?.after?.id === value.id) : undefined;
        const recordedProgress = ownChange?.progress
          ?? (ownChange && ownChange.after?.progress && JSON.stringify(ownChange.before?.progress ?? null) !== JSON.stringify(ownChange.after.progress) ? ownChange.after.progress : undefined);
        const summary = {
          sequence: row.sequence, request_id: r.request_id, summary: r.summary, created_at: r.created_at,
          ...(typeof r.recorded_at === 'number' ? { recorded_at: r.recorded_at } : {}),
          ...(recordedProgress ? { progress: recordedProgress } : {}),
          actor: r.actor, affected_item_count: r.item_ids.length, verification_count: r.verification.length,
          operation, ...(operation === 'create' ? { created_title: r.changes[0].after.title } : {}),
        };
        const entryBytes = byteLength(JSON.stringify(summary));
        const nextBytes = payloadBytes + (records.length ? 1 : 0) + entryBytes;
        if (records.length && nextBytes > 64 * 1024) break;
        records.push(summary);
        payloadBytes = nextBytes;
      }
      const trashedParents = trashedParentsOf(value);
      return { item: value, ...(trashedParents.length ? { trashed_parents: trashedParents } : {}), records, next_before_record: rows.length > records.length ? records.at(-1)?.sequence : null, scope: 'application', sync_status: 'local_saved' };
    }
    if (request.operation === 'activity') {
      object(request, ['operation', 'since', 'until', 'limit']);
      const since = integer(request.since, 1);
      const until = request.until === undefined ? Number.MAX_SAFE_INTEGER : integer(request.until, 1);
      if (until < since) fail('WORK_INVALID_INPUT');
      const limit = request.limit === undefined ? 500 : integer(request.limit, 1);
      if (limit > 1000) fail('WORK_INVALID_INPUT');
      const rows = db.prepare(`SELECT r.sequence,${effectiveExpr} effective_at,COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id WHERE ${effectiveExpr}>=? AND ${effectiveExpr}<=? ORDER BY effective_at DESC, r.sequence DESC LIMIT ?`)
        .all(since, until, limit + 1) as { sequence: number; effective_at: number; data: string }[];
      let truncated = rows.length > limit;
      const records: Record<string, unknown>[] = [];
      let recordsBytes = 14; // '{"records":[]}'
      for (const row of rows.slice(0, limit)) {
        const r = JSON.parse(row.data) as { operation?: string; actor?: { kind?: string }; changes?: unknown; verification?: unknown };
        const changes = (Array.isArray(r.changes) ? r.changes : []) as { before?: { status?: string } | null; after?: { status?: string } }[];
        let created = 0, completed = 0, cancelled = 0;
        for (const change of changes) {
          const beforeStatus = change?.before?.status, afterStatus = change?.after?.status;
          if (change?.before === null) created++;
          if (afterStatus === 'done' && beforeStatus !== 'done') completed++;
          if (afterStatus === 'cancelled' && beforeStatus !== 'cancelled') cancelled++;
        }
        const verification = { reported_passed: 0, reported_failed: 0, not_run: 0, unknown: 0 };
        for (const v of Array.isArray(r.verification) ? r.verification as { outcome?: string }[] : []) {
          const outcome = v?.outcome;
          if (outcome === 'reported_passed' || outcome === 'reported_failed' || outcome === 'not_run' || outcome === 'unknown') verification[outcome]++;
        }
        const operation = r.operation ?? (changes.every(change => change?.before === null) ? 'create' : 'update');
        const entry = { sequence: row.sequence, created_at: row.effective_at, operation,
          actor: r.actor?.kind === 'user' ? 'user' : 'agent', changed_items: changes.length,
          created_items: created, completed, cancelled, verification };
        const entryBytes = byteLength(JSON.stringify(entry));
        const nextBytes = recordsBytes + (records.length ? 1 : 0) + entryBytes;
        if (records.length && nextBytes > 48 * 1024) { truncated = true; break; }
        records.push(entry);
        recordsBytes = nextBytes;
      }
      const stagnantRows = db.prepare("SELECT data FROM umeda_work_items WHERE status IN ('doing','blocked') AND json_extract(data,'$.deleted_at') IS NULL ORDER BY updated_at ASC LIMIT 21").all() as { data: string }[];
      const stagnation: Record<string, unknown>[] = [];
      let stagnationBytes = 17; // '{"stagnation":[]}'
      for (const row of stagnantRows.slice(0, 20)) {
        const v = JSON.parse(row.data) as WorkItem;
        const entry = { id: v.id, kind: v.kind, title: v.title, status: v.status, updated_at: v.updated_at };
        const entryBytes = byteLength(JSON.stringify(entry));
        const nextBytes = stagnationBytes + (stagnation.length ? 1 : 0) + entryBytes;
        if (stagnation.length && nextBytes > 8 * 1024) break;
        stagnation.push(entry);
        stagnationBytes = nextBytes;
      }
      return { activity: { records, truncated, stagnation }, scope: 'application', sync_status: 'local_saved' };
    }
    if (request.operation === 'timeline') {
      object(request, ['operation', 'since', 'until', 'limit']);
      const since = integer(request.since, 0);
      const until = request.until === undefined ? now : integer(request.until, 1);
      if (until < since) fail('WORK_INVALID_INPUT');
      const limit = request.limit === undefined ? 300 : integer(request.limit, 1);
      if (limit > 500) fail('WORK_INVALID_INPUT');
      // Open work stays visible from any start date; finished work only while it was touched inside the window. Items with backfilled events inside the window also appear. Trashed items stay hidden.
      const activeRows = db.prepare(`SELECT data FROM umeda_work_items WHERE json_extract(data,'$.deleted_at') IS NULL AND ((created_at<=? AND (updated_at>=? OR status NOT IN ('done','cancelled'))) OR EXISTS(SELECT 1 FROM umeda_work_record_items ri JOIN umeda_work_records r ON r.request_id=ri.request_id LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id WHERE ri.item_id=umeda_work_items.id AND json_extract(COALESCE(c.data,r.data),'$.recorded_at') IS NOT NULL AND json_extract(COALESCE(c.data,r.data),'$.recorded_at')>=? AND json_extract(COALESCE(c.data,r.data),'$.recorded_at')<=?)) ORDER BY created_at, id LIMIT ?`).all(until, since, since, until, limit + 1) as { data: string }[];
      let truncated = activeRows.length > limit;
      const items: Record<string, unknown>[] = [], included = new Set<string>(), parents = new Set<string>();
      let itemsBytes = 2; // "[]"
      const push = (v: WorkItem): boolean => {
        const entry = { id: v.id, kind: v.kind, title: v.title, status: v.status, revision: v.revision, progress: v.progress, project_ids: v.project_ids, goal_ids: v.goal_ids, created_at: v.created_at, updated_at: v.updated_at };
        const entryBytes = byteLength(JSON.stringify(entry));
        const nextBytes = itemsBytes + (items.length ? 1 : 0) + entryBytes;
        if (items.length && nextBytes > 64 * 1024) return false;
        items.push(entry); itemsBytes = nextBytes; included.add(v.id);
        return true;
      };
      for (const row of activeRows.slice(0, limit)) {
        const v = JSON.parse(row.data) as WorkItem;
        if (!push(v)) { truncated = true; break; }
        for (const parentId of [...v.project_ids, ...v.goal_ids]) if (parents.size < 500) parents.add(parentId);
      }
      // A finished project or goal can sit outside the window while its open work does not; the view still needs its title.
      const contextIds = [...parents].filter(parentId => !included.has(parentId));
      if (contextIds.length) {
        const contextRows = db.prepare(`SELECT data FROM umeda_work_items WHERE id IN (${contextIds.map(() => '?').join(',')}) ORDER BY created_at, id`).all(...contextIds) as { data: string }[];
        for (const row of contextRows) { if (!push(JSON.parse(row.data) as WorkItem)) { truncated = true; break; } }
      }
      const eventRows = db.prepare(`SELECT r.sequence,${effectiveExpr} effective_at,COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c ON c.request_id=r.request_id WHERE ${effectiveExpr}>=? AND ${effectiveExpr}<=? ORDER BY effective_at DESC, r.sequence DESC LIMIT 1001`).all(since, until) as { sequence: number; effective_at: number; data: string }[];
      if (eventRows.length > 1000) truncated = true;
      const events: Record<string, unknown>[] = [];
      let eventsBytes = 2; // "[]"
      for (const row of eventRows.slice(0, 1000)) {
        const r = JSON.parse(row.data) as { actor?: { kind?: string; agent_kind?: unknown }; item_ids?: unknown; summary?: unknown; recorded_at?: unknown };
        const actor = r.actor?.kind === 'user' ? 'user' : 'agent';
        const rawSummary = typeof r.summary === 'string' ? r.summary.replace(/\s+/g, ' ').trim() : '';
        const summary = rawSummary ? (rawSummary.length > 120 ? `${rawSummary.slice(0, 119)}…` : rawSummary) : undefined;
        const agentKind = actor === 'agent' && typeof r.actor?.agent_kind === 'string' && r.actor.agent_kind.trim() ? r.actor.agent_kind.trim().slice(0, 48) : undefined;
        const entry = { sequence: row.sequence, created_at: row.effective_at,
          ...(typeof r.recorded_at === 'number' ? { recorded_at: r.recorded_at } : {}),
          actor,
          item_ids: Array.isArray(r.item_ids) ? r.item_ids.filter((value): value is string => typeof value === 'string' && value.length <= 128).slice(0, 60) : [],
          ...(summary ? { summary } : {}),
          ...(agentKind ? { agent_kind: agentKind } : {}) };
        const entryBytes = byteLength(JSON.stringify(entry));
        const nextBytes = eventsBytes + (events.length ? 1 : 0) + entryBytes;
        if (events.length && nextBytes > 48 * 1024) { truncated = true; break; }
        events.push(entry);
        eventsBytes = nextBytes;
      }
      return { timeline: { items, events, truncated }, scope: 'application', sync_status: 'local_saved' };
    }
    if (request.operation === 'record') {
      object(request, ['operation', 'request_id']);
      const row = db.prepare('SELECT COALESCE(c.data,r.data) data FROM umeda_work_records r LEFT JOIN umeda_work_confirmed_records c USING(request_id) WHERE r.request_id=?').get(id(request.request_id)) as { data: string } | undefined;
      if (!row) return fail('WORK_NOT_FOUND');
      return { record: JSON.parse(row.data), scope: 'application', sync_status: 'local_saved' };
    }
    let normalized: Record<string, unknown>;
    if (request.operation === 'create') {
      object(request, ['operation', 'request_id', 'kind', 'title', 'description', 'project_ids', 'goal_ids', 'knowledge_links']);
      if (!['goal', 'project', 'task'].includes(request.kind)) fail('WORK_INVALID_INPUT');
      normalized = { operation: 'create', request_id: id(request.request_id), kind: request.kind, title: text(request.title, 300),
        description: request.description === undefined ? '' : text(request.description, 8000, false), project_ids: ids(request.project_ids ?? []), goal_ids: ids(request.goal_ids ?? []),
        ...(request.knowledge_links !== undefined ? { knowledge_links: knowledgeLinks(request.knowledge_links) } : {}) };
    } else if (request.operation === 'update') {
      object(request, ['operation', 'request_id', 'summary', 'changes', 'verification', 'recorded_at']);
      if (!Array.isArray(request.changes) || !request.changes.length || request.changes.length > 20) fail('WORK_INVALID_INPUT');
      const changes = request.changes.map(change => {
        const raw = object(change, ['id', 'expected_revision', 'title', 'description', 'status', 'project_ids', 'goal_ids', 'progress', 'knowledge_links', 'trashed']);
        return { id: id(raw.id), expected_revision: integer(raw.expected_revision, 1), ...fields(raw) };
      }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      if (new Set(changes.map(c => c.id)).size !== changes.length) fail('WORK_INVALID_INPUT');
      const rawVerification = request.verification ?? [];
      if (!Array.isArray(rawVerification) || rawVerification.length > 20) fail('WORK_INVALID_INPUT');
      const verification = rawVerification.map(v => {
        const raw = object(v, ['description', 'outcome', 'evidence']);
        if (typeof raw.outcome !== 'string' || !['reported_passed', 'reported_failed', 'not_run', 'unknown'].includes(raw.outcome)) fail('WORK_INVALID_INPUT');
        return { description: text(raw.description, 1000), outcome: raw.outcome, ...(raw.evidence === undefined ? {} : { evidence: text(raw.evidence, 2000, false) }) };
      });
      const recorded_at = request.recorded_at === undefined ? undefined : timestamp(request.recorded_at);
      normalized = { operation: 'update', request_id: id(request.request_id), summary: text(request.summary, 4000), changes, verification, ...(recorded_at !== undefined ? { recorded_at } : {}) };
    } else if (request.operation === 'purge') {
      object(request, ['operation', 'request_id', 'item_ids', 'all']);
      const all = request.all === true;
      if (request.all !== undefined && typeof request.all !== 'boolean') fail('WORK_INVALID_INPUT');
      const itemIds = request.item_ids === undefined ? [] : (() => {
        if (!Array.isArray(request.item_ids) || !request.item_ids.length || request.item_ids.length > 100) return fail('WORK_INVALID_INPUT');
        return [...new Set(request.item_ids.map(id))].sort();
      })();
      if (all === (itemIds.length > 0)) fail('WORK_INVALID_INPUT');
      normalized = { operation: 'purge', request_id: id(request.request_id), ...(all ? { all: true } : { item_ids: itemIds }) };
    } else return fail('WORK_INVALID_INPUT');
    const fingerprint = JSON.stringify(normalized), requestId = normalized.request_id as string;
    const oldReceipt = db.prepare('SELECT fingerprint,result FROM umeda_work_records WHERE request_id=?').get(requestId) as { fingerprint: string; result: string } | undefined;
    if (oldReceipt) return oldReceipt.fingerprint === fingerprint ? JSON.parse(oldReceipt.result) : fail('WORK_REQUEST_REUSED');
    if (request.operation === 'purge') {
      const targetRows = normalized.all
        ? db.prepare("SELECT data FROM umeda_work_items WHERE json_extract(data,'$.deleted_at') IS NOT NULL ORDER BY id LIMIT 100").all() as { data: string }[]
        : (normalized.item_ids as string[]).map(targetId => {
            const found = item(targetId);
            if (!isTrashed(found)) fail('WORK_INVALID_INPUT');
            return { data: JSON.stringify(found) };
          });
      const purgedItems = targetRows.map(row => JSON.parse(row.data) as WorkItem);
      const purgedIds = purgedItems.map(entry => entry.id).sort();
      const purgedSet = new Set(purgedIds);
      const updates: WorkItem[] = [], previous: WorkItem[] = [];
      if (purgedIds.length) {
        const placeholders = purgedIds.map(() => '?').join(',');
        const dependents = db.prepare(`SELECT data FROM umeda_work_items WHERE id NOT IN (${placeholders}) AND (EXISTS(SELECT 1 FROM json_each(data,'$.project_ids') WHERE value IN (${placeholders})) OR EXISTS(SELECT 1 FROM json_each(data,'$.goal_ids') WHERE value IN (${placeholders}))) ORDER BY id`).all(...purgedIds, ...purgedIds, ...purgedIds) as { data: string }[];
        for (const row of dependents) {
          const current = JSON.parse(row.data) as WorkItem;
          const nextProjects = current.project_ids.filter(pid => !purgedSet.has(pid));
          const nextGoals = current.goal_ids.filter(gid => !purgedSet.has(gid));
          if (nextProjects.length === current.project_ids.length && nextGoals.length === current.goal_ids.length) continue;
          previous.push(current);
          const nextItem: WorkItem = { ...current, project_ids: nextProjects, goal_ids: nextGoals, revision: current.revision + 1, updated_at: now };
          updates.push(nextItem);
          db.prepare('INSERT INTO umeda_work_items(id,kind,title,status,data,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,status=excluded.status,data=excluded.data,revision=excluded.revision,updated_at=excluded.updated_at').run(nextItem.id, nextItem.kind, nextItem.title, nextItem.status, JSON.stringify(nextItem), nextItem.revision, nextItem.created_at, nextItem.updated_at);
        }
        db.prepare(`DELETE FROM umeda_work_record_items WHERE item_id IN (${placeholders})`).run(...purgedIds);
        db.prepare(`DELETE FROM umeda_work_items WHERE id IN (${placeholders})`).run(...purgedIds);
      }
      const survivingIds = updates.map(v => v.id).sort();
      const result = {
        purged_ids: purgedIds,
        items: updates.map(v => ({ id: v.id, kind: v.kind, title: v.title, status: v.status, revision: v.revision, progress: v.progress })),
        request_id: requestId, recorded_item_ids: survivingIds, status: 'local_saved', sync_status: 'local_saved', scope: 'application',
      };
      const record = {
        schema_version: 1, request_id: requestId, operation: 'purge' as const,
        summary: `Purged ${purgedIds.length} trashed item(s)`,
        created_at: now, actor, item_ids: survivingIds, purged_ids: purgedIds,
        changes: updates.map((value, i) => ({ before: previous[i] ?? null, after: value })), verification: [],
      };
      db.prepare('INSERT INTO umeda_work_records(request_id,fingerprint,data,result,created_at) VALUES(?,?,?,?,?)').run(requestId, fingerprint, JSON.stringify(record), JSON.stringify(result), now);
      for (const itemId of survivingIds) db.prepare('INSERT INTO umeda_work_record_items(request_id,item_id) VALUES(?,?)').run(requestId, itemId);
      return result;
    }
    const updates: WorkItem[] = [], previous: WorkItem[] = [], progressSnapshots: (WorkProgress | undefined)[] = [];
    const previousById = new Map<string, WorkItem>();
    const recordedAt = normalized.recorded_at as number | undefined;
    const effectiveAt = recordedAt ?? now;
    if (request.operation === 'create') {
      if (db.prepare('SELECT 1 FROM umeda_work_items WHERE id=?').get(createdId)) fail('WORK_VERSION_CONFLICT');
      updates.push({ schema_version: 1, id: createdId, kind: request.kind,
      title: normalized.title as string, description: normalized.description as string, status: request.kind === 'task' ? 'todo' : 'doing',
      project_ids: normalized.project_ids as string[], goal_ids: normalized.goal_ids as string[], progress: null,
      ...(normalized.knowledge_links ? { knowledge_links: normalized.knowledge_links as WorkKnowledgeLink[] } : {}),
      revision: 1, created_at: now, updated_at: now });
      progressSnapshots.push(undefined);
    }
    else for (const c of normalized.changes as ({ id: string; expected_revision: number; trashed?: boolean } & Partial<WorkItemFields>)[]) {
      const value = item(c.id);
      if (value.revision !== c.expected_revision) return fail('WORK_VERSION_CONFLICT');
      previous.push(value);
      previousById.set(value.id, value);
      const { id: _id, expected_revision: _expected, trashed, progress: incomingProgress, ...patch } = c;
      const next: WorkItem = { ...value, ...patch, revision: value.revision + 1, updated_at: now };
      let snapshot: WorkProgress | undefined;
      if (incomingProgress !== undefined) {
        if (value.kind === 'task' && incomingProgress !== null) return fail('WORK_INVALID_RELATION');
        const currentProgressAt = value.progress ? (value.progress.recorded_at ?? value.updated_at) : null;
        const shouldUpdateCurrent = recordedAt === undefined || currentProgressAt === null || effectiveAt >= currentProgressAt;
        if (incomingProgress === null) {
          if (shouldUpdateCurrent) next.progress = null;
        } else {
          snapshot = { percent: incomingProgress.percent, basis: incomingProgress.basis, recorded_at: effectiveAt };
          if (shouldUpdateCurrent) next.progress = snapshot;
        }
      }
      progressSnapshots.push(snapshot);
      if (trashed === true) next.deleted_at = now;
      else if (trashed === false) next.deleted_at = null;
      if (next.knowledge_links && !next.knowledge_links.length) delete next.knowledge_links;
      updates.push(next);
    }
    const updated = new Map(updates.map(v => [v.id, v]));
    const lookup = (itemId: string) => updated.get(itemId) ?? item(itemId);
    const affected = new Set(updates.map(v => v.id));
    for (const value of updates) {
      if ((value.kind !== 'task' && value.project_ids.length) || (value.kind === 'goal' && value.goal_ids.length) || (value.kind === 'task' && value.progress !== null)) fail('WORK_INVALID_RELATION');
      const prev = previousById.get(value.id);
      for (const projectId of value.project_ids) {
        const parent = lookup(projectId);
        if (parent.kind !== 'project') fail('WORK_INVALID_RELATION');
        if (isTrashed(parent) && !prev?.project_ids.includes(projectId)) fail('WORK_INVALID_RELATION');
      }
      for (const goalId of value.goal_ids) {
        const parent = lookup(goalId);
        if (parent.kind !== 'goal') fail('WORK_INVALID_RELATION');
        if (isTrashed(parent) && !prev?.goal_ids.includes(goalId)) fail('WORK_INVALID_RELATION');
      }
    }
    // A task's work appears in its project's and goal's journals without inventing their completion.
    for (const value of [...previous, ...updates]) {
      value.goal_ids.forEach(v => affected.add(v));
      for (const projectId of value.project_ids) {
        affected.add(projectId); lookup(projectId).goal_ids.forEach(v => affected.add(v));
      }
    }
    for (const value of updates) db.prepare('INSERT INTO umeda_work_items(id,kind,title,status,data,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,status=excluded.status,data=excluded.data,revision=excluded.revision,updated_at=excluded.updated_at').run(value.id, value.kind, value.title, value.status, JSON.stringify(value), value.revision, value.created_at, value.updated_at);
    const result = { items: request.operation === 'create' ? updates : updates.map(v => ({ id: v.id, kind: v.kind, title: v.title, status: v.status, revision: v.revision, progress: v.progress })),
      request_id: requestId, recorded_item_ids: [...affected].sort(), status: 'local_saved', sync_status: 'local_saved', scope: 'application' };
    const record = { schema_version: 1, request_id: requestId, operation: request.operation, summary: request.operation === 'create' ? `Created: ${updates[0].title}` : normalized.summary,
      created_at: now, ...(recordedAt !== undefined ? { recorded_at: recordedAt } : {}), actor, item_ids: result.recorded_item_ids,
      changes: updates.map((value, i) => ({ before: previous[i] ?? null, after: value, ...(progressSnapshots[i] ? { progress: progressSnapshots[i] } : {}) })), verification: normalized.verification ?? [] };
    db.prepare('INSERT INTO umeda_work_records(request_id,fingerprint,data,result,created_at) VALUES(?,?,?,?,?)').run(requestId, fingerprint, JSON.stringify(record), JSON.stringify(result), now);
    for (const itemId of affected) db.prepare('INSERT INTO umeda_work_record_items(request_id,item_id) VALUES(?,?)').run(requestId, itemId);
    return result;
  })();
}
