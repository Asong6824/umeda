import {
  assignTemplatePaletteSlot,
  type CreationPaletteSlot,
  type CreationTemplate,
} from '@umeda/maker-shared/creation-studio';

/**
 * Shared low-saturation categorical palette tokens (registered in themes/colors.ts,
 * sourced from docs/design-rules/umeda-shared-palette.md §3.4).
 * Ensures every template version keeps one stable color across Templates, Works, and Analytics.
 */
export const CREATION_PALETTE_VAR: Record<CreationPaletteSlot, string> = {
  1: 'var(--work-project-1)',
  2: 'var(--work-project-2)',
  3: 'var(--work-project-3)',
  4: 'var(--work-project-4)',
  5: 'var(--work-project-5)',
  neutral: 'var(--work-project-neutral)',
};

export function orderTemplatesForEvolution(templates: readonly CreationTemplate[]): CreationTemplate[] {
  return [...templates].sort((a, b) => {
    const seriesCmp = (a.series_id ?? '').localeCompare(b.series_id ?? '');
    if (seriesCmp !== 0) return seriesCmp;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.version.localeCompare(b.version, undefined, { numeric: true });
  });
}

export function templateColorVar(
  templateId: string | null | undefined,
  orderedTemplateIds: readonly string[],
): string {
  const slot = assignTemplatePaletteSlot(templateId, orderedTemplateIds);
  return CREATION_PALETTE_VAR[slot];
}
