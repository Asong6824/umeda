import { DEFAULT_NODE_MAX_OLD_SPACE, withDefaultNodeMemory } from './node-memory-options.mjs';

/**
 * `electron-forge start` keeps 33 Rollup watchers and the renderer Vite server in one
 * Node process. Measured 2026-11-27: the main target alone retains ~4.6 GB after its
 * first watch build, the other 32 targets ~1.8 GB together, so steady state is ~6.4 GB
 * before any rebuild. The old 6 GB cap died during startup, which also killed the
 * renderer dev server and showed up as a "dead renderer". 12 GB leaves room for a main
 * rebuild. An explicit developer override always wins.
 */
export const DESKTOP_DEV_MAX_OLD_SPACE = DEFAULT_NODE_MAX_OLD_SPACE;

export function withDesktopDevNodeOptions(env = process.env) {
  return withDefaultNodeMemory(env);
}
