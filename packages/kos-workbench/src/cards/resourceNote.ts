import type { VaultSummary } from '@cindy/device-link';
import { parseMetadata, splitMarkdown } from '../documents';
import { uniqueId } from '../library/ports';
import { cardRef, contentDigest, metadataOf } from './model';

/**
 * One note per source holds the owner's highlights and the AI's chapter breakdown.
 * Each entry is a Markdown block: a hidden marker with its origin and position, the
 * text, and a trailing `^block-id` so Obsidian block links and splits address it.
 *
 *   <!-- kos-entry {"id":"b-3f2a","by":"human","location":"pdf:12","label":"第 12 页"} -->
 *   > quoted text
 *
 *   my note ^b-3f2a
 *   ↳ [[cards/xyz|split card]]
 */
export interface ResourceEntry { id: string; by: 'human' | 'ai'; location?: string; label?: string; section: string; text: string; splits: string[] }
const MARKER = /^<!-- kos-entry (\{.*\}) -->$/;
export const HUMAN_SECTION = '划线与批注';

export function isResourceNote(file: VaultSummary) { return metadataOf(file).card_kind === 'resource-note'; }
/** Stable per source identity, so every device finds the same note without a lookup table. */
export function resourceNotePath(source: VaultSummary) { return `cards/resource-${contentDigest(cardRef(source).id).slice(0, 16)}.md`; }
export function findResourceNote(source: VaultSummary, files: VaultSummary[]) {
  const id = cardRef(source).id, live = files.filter(file => !file.deleted);
  return live.find(file => { const ref = metadataOf(file).source_card as { id?: unknown } | undefined; return isResourceNote(file) && ref?.id === id; })
    ?? live.find(file => file.path === resourceNotePath(source));
}

export function parseResourceEntries(text: string): ResourceEntry[] {
  const lines = splitMarkdown(text).body.split('\n'), entries: ResourceEntry[] = [];
  let section = '', current: (ResourceEntry & { done: boolean }) | null = null;
  const close = () => { if (current) { current.text = current.text.replace(/\n+$/, ''); const { done: _, ...entry } = current; entries.push(entry); } current = null; };
  for (const line of lines) {
    const heading = /^## (.+)$/.exec(line);
    const marker = MARKER.exec(line);
    if (heading) { close(); section = heading[1].trim(); continue; }
    if (marker) {
      close();
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(marker[1]); } catch { continue; }
      if (typeof meta.id !== 'string' || !/^[A-Za-z0-9-]{1,40}$/.test(meta.id)) continue;
      current = { id: meta.id, by: meta.by === 'ai' ? 'ai' : 'human', section, text: '', splits: [], done: false,
        ...(typeof meta.location === 'string' ? { location: meta.location } : {}), ...(typeof meta.label === 'string' ? { label: meta.label } : {}) };
      continue;
    }
    if (!current) continue;
    if (current.done) { const link = /^↳ \[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(line); if (link) current.splits.push(`${link[1]}.md`); continue; }
    const end = line.endsWith(` ^${current.id}`);
    current.text += `${end ? line.slice(0, -(current.id.length + 2)) : line}\n`;
    if (end) current.done = true;
  }
  close();
  return entries;
}

function entryBlock(entry: Omit<ResourceEntry, 'section' | 'splits'>) {
  const meta = { id: entry.id, by: entry.by, ...(entry.location ? { location: entry.location } : {}), ...(entry.label ? { label: entry.label } : {}) };
  return `<!-- kos-entry ${JSON.stringify(meta)} -->\n${entry.text.trim()} ^${entry.id}\n`;
}
/** Appends under its section heading; an unknown section is created at the end. Other text is untouched. */
export function appendResourceEntry(text: string, entry: Omit<ResourceEntry, 'id' | 'splits'> & { id?: string }) {
  const parts = splitMarkdown(text), id = entry.id ?? `b-${uniqueId().replace(/-/g, '').slice(0, 10)}`;
  const block = entryBlock({ ...entry, id }), lines = parts.body.replace(/\n*$/, '\n').split('\n');
  const start = lines.findIndex(line => line === `## ${entry.section}`);
  let body: string;
  if (start < 0) body = `${parts.body.replace(/\n*$/, '')}\n\n## ${entry.section}\n\n${block}`;
  else {
    const next = lines.findIndex((line, index) => index > start && /^## /.test(line));
    const before = lines.slice(0, next < 0 ? lines.length : next).join('\n').replace(/\n*$/, '');
    const after = next < 0 ? '' : `\n\n${lines.slice(next).join('\n')}`;
    body = `${before}\n\n${block}${after}`;
  }
  return { id, text: `${text.slice(0, text.length - parts.body.length)}${body.replace(/^\n+/, '\n')}` };
}
/** Records split cards after their entries; entry text is never removed or rewritten. */
export function linkSplitCard(text: string, ids: string[], card: { path: string; title: string }) {
  const parts = splitMarkdown(text), wanted = new Set(ids), link = `↳ [[${card.path.replace(/\.md$/i, '')}|${card.title.replace(/[\]|\n]/g, ' ')}]]`;
  const lines = parts.body.split('\n').flatMap(line => { const id = /\^([A-Za-z0-9-]{1,40})$/.exec(line)?.[1]; return id && wanted.has(id) ? [line, link] : [line]; });
  return `${text.slice(0, text.length - parts.body.length)}${lines.join('\n')}`;
}
export function resourceNoteSource(text: string): { id: string; path: string } | null {
  try { const ref = parseMetadata(splitMarkdown(text).frontmatter).source_card as { id?: unknown; path?: unknown }; return typeof ref?.id === 'string' && typeof ref.path === 'string' ? { id: ref.id, path: ref.path } : null; }
  catch { return null; }
}
