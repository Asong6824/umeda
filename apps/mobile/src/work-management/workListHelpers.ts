import type { WorkItemStatus, WorkItemSummary } from '@cindy/maker-shared/work-management';
import type { WorkSyncStatus } from '@cindy/maker-shared/work-replication';

export type WorkStatusFilter = 'all' | 'doing' | 'blocked' | 'todo' | 'done';

export const WORK_STATUS_FILTERS: readonly WorkStatusFilter[] = ['all', 'doing', 'blocked', 'todo', 'done'];

export type WorkListRow =
  | {
      id: string;
      rowType: 'group';
      groupKey: string;
      title: string;
      count: number;
      avgPercent: number | null;
      accentIndex: number;
    }
  | {
      id: string;
      rowType: 'item';
      item: WorkItemSummary;
      isFirstInGroup: boolean;
      isLastInGroup: boolean;
      grouped: boolean;
      accentIndex: number;
    };

export type WorkBodyBlock =
  | { type: 'heading'; text: string }
  | { type: 'checklist'; checked: boolean; text: string }
  | { type: 'bullet'; text: string }
  | { type: 'paragraph'; text: string };

/** Strip Obsidian-style [[target|alias]] or [[target]] syntax into clean display text. */
export function stripWikiLinks(text: string): string {
  return text.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, alias?: string) => (alias ?? target).trim());
}

/** Parse a work description into lightweight structured blocks for native detail preview. */
export function parseWorkBodyBlocks(markdown: string): WorkBodyBlock[] {
  const blocks: WorkBodyBlock[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', text: stripWikiLinks(heading[1]) });
      continue;
    }
    const checklist = line.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (checklist) {
      blocks.push({ type: 'checklist', checked: checklist[1].toLowerCase() === 'x', text: stripWikiLinks(checklist[2]) });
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

export function buildWorkListRows(
  items: readonly WorkItemSummary[],
  options: {
    groupByProject: boolean;
    projectTitles: Readonly<Record<string, string>>;
    ungroupedLabel: string;
    statusFilter: WorkStatusFilter;
  },
): WorkListRow[] {
  const filtered = options.statusFilter === 'all'
    ? items
    : items.filter(item => item.status === options.statusFilter);

  if (!filtered.length) return [];

  const hasAnyProject = options.groupByProject && filtered.some(item => (item.project_ids?.length ?? 0) > 0);
  if (!hasAnyProject) {
    return filtered.map((item, idx) => ({
      id: item.id,
      rowType: 'item',
      item,
      isFirstInGroup: idx === 0,
      isLastInGroup: idx === filtered.length - 1,
      grouped: false,
      accentIndex: 0,
    }));
  }

  const buckets = new Map<string, WorkItemSummary[]>();
  const ungrouped: WorkItemSummary[] = [];
  for (const item of filtered) {
    const projectId = item.project_ids?.[0];
    if (!projectId) {
      ungrouped.push(item);
      continue;
    }
    const list = buckets.get(projectId) ?? [];
    list.push(item);
    buckets.set(projectId, list);
  }

  const orderedGroups: Array<{ key: string; title: string; items: WorkItemSummary[] }> = [];
  for (const [projectId, groupItems] of buckets.entries()) {
    const rawTitle = options.projectTitles[projectId] ?? projectId;
    orderedGroups.push({
      key: projectId,
      title: stripWikiLinks(rawTitle),
      items: groupItems,
    });
  }
  if (ungrouped.length) {
    orderedGroups.push({
      key: '__ungrouped__',
      title: options.ungroupedLabel,
      items: ungrouped,
    });
  }

  const rows: WorkListRow[] = [];
  orderedGroups.forEach((group, groupIndex) => {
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
      accentIndex: groupIndex,
    });
    group.items.forEach((item, idx) => {
      rows.push({
        id: item.id,
        rowType: 'item',
        item,
        isFirstInGroup: idx === 0,
        isLastInGroup: idx === group.items.length - 1,
        grouped: true,
        accentIndex: groupIndex,
      });
    });
  });

  return rows;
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
