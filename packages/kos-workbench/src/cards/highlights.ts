import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import type { ReadingState } from '../reader/state';
import type { ReaderAnnotationColor } from '../reader/model';
import { cardsFromFiles } from './model';
import { displayTitle } from '../documents';
import { parseResourceEntries, resourceNoteSource } from './resourceNote';
import { metadataOf, resolveCard } from './model';

/**
 * Every highlight in one list. Two stores exist: reader marks (`90_系统/umeda/reading/*.json`,
 * shown in the reader) and entries added to a resource note. Both are read, never rewritten.
 */
export interface HighlightItem {
  key: string; origin: 'mark' | 'note'; by: 'human' | 'ai';
  source?: VaultSummary; sourceTitle: string; noteFile?: VaultSummary;
  text: string; note: string; label: string; location: string; color?: ReaderAnnotationColor; at: string;
}
export interface HighlightCollection { items: HighlightItem[]; unreadable: number }

const READING_PREFIX = '90_系统/umeda/reading/';
function findSource(record: Pick<ReadingState, 'path' | 'documentId'>, files: VaultSummary[]) {
  const live = files.filter(file => !file.deleted);
  return record.documentId ? live.find(file => file.documentId === record.documentId) : live.find(file => file.path === record.path || file.aliases?.includes(record.path));
}

export async function collectHighlights(store: LibraryModel, vaultId: string): Promise<HighlightCollection> {
  const files = store.files(vaultId), items: HighlightItem[] = [];
  let unreadable = 0;
  for (const file of files.filter(file => !file.deleted && file.path.startsWith(READING_PREFIX) && file.path.endsWith('.json'))) {
    let record: ReadingState;
    try { record = JSON.parse(await store.readText(vaultId, file)) as ReadingState; } catch { unreadable++; continue; }
    if (record?.version !== 1 || !Array.isArray(record.annotations)) { unreadable++; continue; }
    const source = findSource(record, files), deleted = record.deleted ?? {};
    for (const mark of record.annotations) {
      if (typeof mark?.id !== 'string' || typeof mark.text !== 'string' || (Object.hasOwn(deleted, mark.id) && mark.updatedAt <= deleted[mark.id])) continue;
      items.push({ key: `mark:${mark.id}`, origin: 'mark', by: 'human', source, sourceTitle: source ? displayTitle(source) : record.path.split('/').at(-1)!,
        text: mark.text, note: mark.note ?? '', label: mark.positionLabel ?? '', location: mark.location ?? '', color: mark.color, at: mark.createdAt ?? mark.updatedAt ?? '' });
    }
  }
  for (const card of cardsFromFiles(files).filter(card => metadataOf(card.file).card_kind === 'resource-note')) {
    let text: string;
    try { text = await store.readText(vaultId, card.file); } catch { unreadable++; continue; }
    const ref = resourceNoteSource(text), source = ref ? resolveCard(ref, files) : undefined;
    for (const entry of parseResourceEntries(text))
      items.push({ key: `note:${card.file.path}:${entry.id}`, origin: 'note', by: entry.by, source, noteFile: card.file,
        sourceTitle: source ? displayTitle(source) : card.title, text: entry.text, note: '', label: entry.label ?? '', location: entry.location ?? '', at: String(card.file.modifiedAt) });
  }
  return { items, unreadable };
}
