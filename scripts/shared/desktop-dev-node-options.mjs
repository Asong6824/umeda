/**
 * `electron-forge start` keeps 33 Rollup watchers and the renderer Vite server in one
 * Node process. Measured 2026-11-27: the main target alone retains ~4.6 GB after its
 * first watch build, the other 32 targets ~1.8 GB together, so steady state is ~6.4 GB
 * before any rebuild. The old 6 GB cap died during startup, which also killed the
 * renderer dev server and showed up as a "dead renderer". 12 GB leaves room for a main
 * rebuild. An explicit developer override always wins.
 */
export const DESKTOP_DEV_MAX_OLD_SPACE = 12288;

const MAX_OLD_SPACE_OPTION = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:=|\s)/;

export function withDesktopDevNodeOptions(env = process.env) {
  const next = { ...env };
  const existing = next.NODE_OPTIONS?.trim() ?? '';
  if (!MAX_OLD_SPACE_OPTION.test(existing)) {
    next.NODE_OPTIONS = [existing, `--max-old-space-size=${DESKTOP_DEV_MAX_OLD_SPACE}`]
      .filter(Boolean)
      .join(' ');
  }
  return next;
}
