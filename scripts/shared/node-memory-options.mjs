/**
 * Default heap budget for full-repository Node entry points.
 *
 * Keep this value in one place so development, type checking and packaging do
 * not silently drift back to smaller process limits. An explicit max-old-space
 * option supplied by the caller always wins.
 */
export const DEFAULT_NODE_MAX_OLD_SPACE = 12288;

const MAX_OLD_SPACE_OPTION = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:=|\s)/;

export function withDefaultNodeMemory(env = process.env) {
  const next = { ...env };
  const existing = next.NODE_OPTIONS?.trim() ?? '';
  if (!MAX_OLD_SPACE_OPTION.test(existing)) {
    next.NODE_OPTIONS = [existing, `--max-old-space-size=${DEFAULT_NODE_MAX_OLD_SPACE}`]
      .filter(Boolean)
      .join(' ');
  }
  return next;
}

