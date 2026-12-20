import { splitWorkDescription, type WorkItemStatus, type WorkItemSummary, type WorkProgressRecord } from '@cindy/maker-shared/work-management';
import type { WorkSyncStatus } from '@cindy/maker-shared/work-replication';
import type { ThemeColors } from '@/theme';

export type WorkStatusFilter = 'all' | 'doing' | 'blocked' | 'todo' | 'done';

export const WORK_STATUS_FILTERS: readonly WorkStatusFilter[] = ['all', 'doing', 'blocked', 'todo', 'done'];

export type WorkProjectPaletteSlot = 1 | 2 | 3 | 4 | 5 | 'neutral';

export type WorkListRow =
  | {
      id: string;
      rowType: 'group';
      groupKey: string;
      title: string;
      count: number;
      avgPercent: number | null;
      paletteSlot: WorkProjectPaletteSlot;
      trashedParent?: boolean;
    }
  | {
      id: string;
      rowType: 'item';
      item: WorkItemSummary;
      isFirstInGroup: boolean;
      isLastInGroup: boolean;
      grouped: boolean;
      paletteSlot: WorkProjectPaletteSlot;
    };

export type WorkBodyBlock =
  | { type: 'heading'; text: string }
  | { type: 'checklist'; checked: boolean; text: string; lineIndex: number }
  | { type: 'bullet'; text: string }
  | { type: 'paragraph'; text: string };

/** Strip Obsidian-style [[target|alias]] or [[target]] syntax into clean display text. */
export function stripWikiLinks(text: string): string {
  return text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) => (alias ?? target).trim());
}

/** Deterministic project/goal color-family slot map matching Desktop timelineModel.ts. */
export function buildProjectSlotMap(
  items: readonly (Pick<WorkItemSummary, 'id' | 'kind'> & { created_at?: number })[],
  kind: 'project' | 'goal' = 'project',
): Map<string, WorkProjectPaletteSlot> {
  const matched = items
    .filter(item => item.kind === kind)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const map = new Map<string, WorkProjectPaletteSlot>();
  matched.forEach((item, index) => {
    map.set(item.id, ((index % 5) + 1) as 1 | 2 | 3 | 4 | 5);
  });
  return map;
}

export function workProjectPaletteSlot(
  projectId: string | null | undefined,
  slotMap?: ReadonlyMap<string, WorkProjectPaletteSlot>,
): WorkProjectPaletteSlot {
  if (!projectId) return 'neutral';
  const mapped = slotMap?.get(projectId);
  if (mapped) return mapped;
  let hash = 2166136261;
  for (let i = 0; i < projectId.length; i++) {
    hash ^= projectId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (((hash >>> 0) % 5) + 1) as 1 | 2 | 3 | 4 | 5;
}

export function resolveWorkProjectColor(colors: ThemeColors, slot: WorkProjectPaletteSlot): string {
  switch (slot) {
    case 1: return colors.workProject1;
    case 2: return colors.workProject2;
    case 3: return colors.workProject3;
    case 4: return colors.workProject4;
    case 5: return colors.workProject5;
    default: return colors.workProjectNeutral;
  }
}

export function resolveWorkStatusColor(colors: ThemeColors, status: WorkItemStatus): string {
  switch (status) {
    case 'doing': return colors.workStatusDoing;
    case 'done': return colors.workStatusDone;
    case 'blocked': return colors.workStatusBlocked;
    case 'cancelled': return colors.workStatusCancelled;
    default: return colors.workStatusTodo;
  }
}

/** Parse a work description into lightweight structured blocks for native detail preview. */
export function parseWorkBodyBlocks(markdown: string): WorkBodyBlock[] {
  const blocks: WorkBodyBlock[] = [];
  const lines = markdown.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex].trim();
    if (!line) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', text: stripWikiLinks(heading[1]) });
      continue;
    }
    const checklist = line.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (checklist) {
      blocks.push({ type: 'checklist', checked: checklist[1].toLowerCase() === 'x', text: stripWikiLinks(checklist[2]), lineIndex });
      continue;
    }
    const bullet = line.match(/^[-*]\s+(.+)$/);
    if (bullet) {
      blocks.push({ type: 'bullet', text: stripWikiLinks(bullet[1]) });
      continue;
    }
    blocks.push({ type: 'paragraph', text: stripWikiLinks(line) });
  }
  return blocks;
}

/** Toggle a single Markdown checklist item (`- [ ]` ↔ `- [x]`) by its 0-based line index inside the body text. */
export function toggleMarkdownChecklistLine(body: string, lineIndex: number): string | null {
  const lines = body.split(/\r?\n/);
  const target = lines[lineIndex];
  if (typeof target !== 'string') return null;
  const match = target.match(/^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/);
  if (!match) return null;
  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join('\n');
}

export function buildWorkListRows(
  items: readonly WorkItemSummary[],
  options: {
    groupByProject: boolean;
    projectTitles: Readonly<Record<string, string>>;
    projectOrder?: readonly string[];
    projectSlotMap?: ReadonlyMap<string, WorkProjectPaletteSlot>;
    goalSlotMap?: ReadonlyMap<string, WorkProjectPaletteSlot>;
    ungroupedLabel: string;
    statusFilter: WorkStatusFilter;
    hideCompleted?: boolean;
  },
): WorkListRow[] {
  const filtered = items.filter(item => {
    if (options.statusFilter !== 'all') return item.status === options.statusFilter;
    if (options.hideCompleted && !isOpenWorkStatus(item.status)) return false;
    return true;
  });

  if (!filtered.length) return [];

  const hasAnyProject = options.groupByProject && filtered.some(item => (item.project_ids?.length ?? 0) > 0);
  if (!hasAnyProject) {
    return filtered.map((item, idx) => {
      const slot = item.kind === 'project'
        ? workProjectPaletteSlot(item.id, options.projectSlotMap)
        : item.kind === 'goal'
          ? workProjectPaletteSlot(item.id, options.goalSlotMap)
          : workProjectPaletteSlot(item.project_ids?.[0], options.projectSlotMap);
      return {
        id: item.id,
        rowType: 'item',
        item,
        isFirstInGroup: idx === 0,
        isLastInGroup: idx === filtered.length - 1,
        grouped: false,
        paletteSlot: slot,
      };
    });
  }

  const buckets = new Map<string, WorkItemSummary[]>();
  const ungrouped: WorkItemSummary[] = [];
  const knownProjects = options.projectOrder ? new Set(options.projectOrder) : null;
  for (const item of filtered) {
    const projectId = knownProjects
      ? (item.project_ids?.find(pid => knownProjects.has(pid)) ?? item.project_ids?.[0])
      : item.project_ids?.[0];
    if (!projectId) {
      ungrouped.push(item);
      continue;
    }
    const list = buckets.get(projectId) ?? [];
    list.push(item);
    buckets.set(projectId, list);
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  if (options.projectOrder) {
    for (const id of options.projectOrder) {
      if (buckets.has(id) && !seen.has(id)) {
        seen.add(id);
        orderedIds.push(id);
      }
    }
  }
  for (const id of buckets.keys()) {
    if (!seen.has(id)) orderedIds.push(id);
  }

  const trashedProjectTitles = new Map<string, string>();
  for (const item of filtered) {
    for (const parent of item.trashed_parents ?? []) {
      if (parent.kind === 'project') trashedProjectTitles.set(parent.id, parent.title);
    }
  }
  const orderedGroups: Array<{ key: string; title: string; items: WorkItemSummary[]; paletteSlot: WorkProjectPaletteSlot; trashedParent?: boolean }> = orderedIds.map(projectId => {
    const isTrashed = trashedProjectTitles.has(projectId) && !options.projectTitles[projectId];
    return {
      key: projectId,
      title: stripWikiLinks(options.projectTitles[projectId] ?? trashedProjectTitles.get(projectId) ?? projectId),
      items: buckets.get(projectId) ?? [],
      paletteSlot: isTrashed ? 'neutral' : workProjectPaletteSlot(projectId, options.projectSlotMap),
      trashedParent: isTrashed,
    };
  });

  if (ungrouped.length) {
    orderedGroups.push({
      key: '__ungrouped__',
      title: options.ungroupedLabel,
      items: ungrouped,
      paletteSlot: 'neutral',
    });
  }

  const rows: WorkListRow[] = [];
  for (const group of orderedGroups) {
    const withProgress = group.items.filter(item => item.progress !== null);
    const avgPercent = withProgress.length
      ? Math.round(withProgress.reduce((sum, item) => sum + (item.progress?.percent ?? 0), 0) / withProgress.length)
      : null;
    rows.push({
      id: `group:${group.key}`,
      rowType: 'group',
      groupKey: group.key,
      title: group.title,
      count: group.items.length,
      avgPercent,
      paletteSlot: group.paletteSlot,
      ...(group.trashedParent ? { trashedParent: true } : {}),
    });
    group.items.forEach((item, idx) => {
      rows.push({
        id: item.id,
        rowType: 'item',
        item,
        isFirstInGroup: idx === 0,
        isLastInGroup: idx === group.items.length - 1,
        grouped: true,
        paletteSlot: group.paletteSlot,
      });
    });
  }

  return rows;
}

/** Format a work progress record into Markdown with before → after field diffs and verification outcomes. */
export function formatWorkRecordMarkdown(
  record: WorkProgressRecord,
  options: {
    statusLabel: string;
    progressLabel: string;
    relatedLabel: string;
    verificationLabel: string;
    stateText(status: WorkItemStatus): string;
    verificationStateText(outcome: string): string;
    relatedTitles: Readonly<Record<string, string>>;
  },
): string {
  const sections: string[] = [];
  if (record.summary) sections.push(record.summary);

  for (const change of record.changes) {
    const lines: string[] = [];
    const before = change.before;
    const after = change.after;
    if (before && before.title !== after.title) {
      lines.push(`## ${before.title} → ${after.title}`);
    } else {
      lines.push(`## ${after.title}`);
    }

    if (before && before.status !== after.status) {
      lines.push(`- **${options.statusLabel}**: ${options.stateText(before.status)} → ${options.stateText(after.status)}`);
    } else {
      lines.push(`- **${options.statusLabel}**: ${options.stateText(after.status)}`);
    }

    const logged = change.progress;
    const beforePct = before?.progress ? `${before.progress.percent}%` : null;
    const afterPct = after.progress ? `${after.progress.percent}%` : null;
    if (logged && (!after.progress || logged.percent !== after.progress.percent || logged.basis !== after.progress.basis)) {
      const basis = logged.basis ? ` (${stripWikiLinks(logged.basis)})` : '';
      lines.push(`- **${options.progressLabel}**: ${logged.percent}%${basis}`);
    } else if (beforePct !== afterPct && (beforePct || afterPct)) {
      const basis = after.progress?.basis ? ` (${stripWikiLinks(after.progress.basis)})` : '';
      lines.push(`- **${options.progressLabel}**: ${beforePct ?? '—'} → ${afterPct ?? '—'}${basis}`);
    } else if (afterPct) {
      const basis = after.progress?.basis ? ` (${stripWikiLinks(after.progress.basis)})` : '';
      lines.push(`- **${options.progressLabel}**: ${afterPct}${basis}`);
    }

    const formatIds = (ids: readonly string[]) =>
      ids.map(id => stripWikiLinks(options.relatedTitles[id] ?? id)).join(', ');
    const beforeLinks = before ? [...before.project_ids, ...before.goal_ids] : [];
    const afterLinks = [...after.project_ids, ...after.goal_ids];
    if (before && beforeLinks.join('|') !== afterLinks.join('|')) {
      lines.push(`- **${options.relatedLabel}**: ${formatIds(beforeLinks) || '—'} → ${formatIds(afterLinks) || '—'}`);
    }

    const body = splitWorkDescription(after.description).body.trim();
    if (body) lines.push('', body);
    sections.push(lines.join('\n'));
  }

  if (record.verification.length > 0) {
    const verificationLines = [`### ${options.verificationLabel}`];
    for (const entry of record.verification) {
      const outcome = options.verificationStateText(entry.outcome);
      verificationLines.push(`- **${outcome}** · ${entry.description}`);
      if (entry.evidence?.trim()) {
        verificationLines.push('', entry.evidence.trim());
      }
    }
    sections.push(verificationLines.join('\n'));
  }

  return sections.join('\n\n');
}

export function resolveSyncTone(sync: WorkSyncStatus | null): 'error' | 'queued' | 'ready' {
  if (!sync) return 'ready';
  if (sync.conflicts.length > 0 || sync.error) return 'error';
  if (sync.queued > 0) return 'queued';
  return 'ready';
}

export function isOpenWorkStatus(status: WorkItemStatus): boolean {
  return status !== 'done' && status !== 'cancelled';
}

export function formatRecordTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${month}/${day} ${hours}:${minutes}`;
}

/** Parse flexible local date/time input (`YYYY-MM-DD` or `YYYY-MM-DD HH:mm`) for Mobile progress backfilling. */
export function parseFlexibleWorkDateTime(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : 12;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  const ts = date.getTime();
  if (!Number.isSafeInteger(ts) || ts < 1) return null;
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return ts;
}
