import {
  CREATION_ASSET_KINDS as SHARED_ASSET_KINDS,
  CREATION_EDITABLE_ASSET_KINDS as SHARED_EDITABLE_ASSET_KINDS,
  assignTemplatePaletteSlot,
  deriveCreationSeriesId,
  stagesForCreationKind,
  type CreationAssetKind,
  type CreationPaletteSlot,
  type CreationPublicationStatus,
  type CreationStage,
  type CreationTemplate,
} from '@umeda/maker-shared/creation-studio';
import type { ThemeColors } from '@/theme';

export { deriveCreationSeriesId, stagesForCreationKind };

export const CREATION_STAGES_ORDER: readonly CreationStage[] = [
  'planned',
  'drafting',
  'scripting',
  'voiced',
  'stills_checked',
  'rendered',
  'approved',
  'published',
  'archived',
];

export const CREATION_PUB_STATUSES: readonly CreationPublicationStatus[] = [
  'planned',
  'draft',
  'published',
  'taken_down',
  'archived',
];

export const CREATION_ASSET_KINDS: readonly CreationAssetKind[] = SHARED_ASSET_KINDS;
export const CREATION_EDITABLE_ASSET_KINDS: readonly CreationAssetKind[] = SHARED_EDITABLE_ASSET_KINDS;

export function orderTemplatesForEvolution(templates: readonly CreationTemplate[]): CreationTemplate[] {
  return [...templates].sort((a, b) => {
    const seriesCmp = (a.series_id ?? '').localeCompare(b.series_id ?? '');
    if (seriesCmp !== 0) return seriesCmp;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.version.localeCompare(b.version, undefined, { numeric: true });
  });
}

export function resolvePaletteSlotColor(colors: ThemeColors, slot: CreationPaletteSlot): string {
  switch (slot) {
    case 1: return colors.workProject1;
    case 2: return colors.workProject2;
    case 3: return colors.workProject3;
    case 4: return colors.workProject4;
    case 5: return colors.workProject5;
    case 'neutral': return colors.workProjectNeutral;
  }
}

export function resolveTemplateAccentColor(
  colors: ThemeColors,
  templateId: string | null | undefined,
  orderedTemplateIds: readonly string[],
): string {
  return resolvePaletteSlotColor(colors, assignTemplatePaletteSlot(templateId, orderedTemplateIds));
}

export function resolveStageDotColor(colors: ThemeColors, stage: CreationStage): string {
  switch (stage) {
    case 'published':
      return colors.workStatusDone;
    case 'approved':
    case 'rendered':
    case 'stills_checked':
    case 'voiced':
    case 'scripting':
    case 'drafting':
      return colors.workStatusDoing;
    case 'archived':
      return colors.workStatusCancelled;
    case 'planned':
    default:
      return colors.workStatusTodo;
  }
}

export function parseCsvTags(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

export function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatShortDate(timestamp: number | null | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const d = new Date(timestamp);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

export function formatDateTimeCompact(timestamp: number | null | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—';
  const d = new Date(timestamp);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits).replace(/\.0+$/, '')}%`;
}

export function formatSecondsCompact(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value.toFixed(1).replace(/\.0$/, '')}s`;
}

export function formatPublishAge(hours: number | null | undefined): string {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) return '—';
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${(hours / 24).toFixed(1).replace(/\.0$/, '')}d`;
}

export function formatBytesCompact(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function computeDeltaValue(
  current: number | null | undefined,
  baseline: number | null | undefined,
): number | null {
  if (typeof current !== 'number' || typeof baseline !== 'number') return null;
  if (!Number.isFinite(current) || !Number.isFinite(baseline)) return null;
  return Math.round((current - baseline) * 100) / 100;
}

export function formatSignedDelta(delta: number | null, suffix = ''): string {
  if (delta === null) return '';
  const sign = delta > 0 ? '+' : '';
  return `${sign}${delta.toFixed(1).replace(/\.0$/, '')}${suffix}`;
}

export function isSafeExternalUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}
