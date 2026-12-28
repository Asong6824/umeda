/**
 * Antigravity (`agy`) filesystem customization scanner.
 *
 * Matches `agy` native skill discovery roots (one level deep per `skills/` directory):
 *   - User global:
 *       ~/.agents/skills/<name>/SKILL.md        (cross-engine shared root)
 *       ~/.gemini/config/skills/<name>/SKILL.md (Antigravity global root)
 *   - Workspace / project (walking from cwd up to the nearest Git repository root):
 *       <ancestor>/.agents/skills/<name>/SKILL.md
 *       <ancestor>/.agent/skills/<name>/SKILL.md
 *       <ancestor>/_agents/skills/<name>/SKILL.md
 *       <ancestor>/_agent/skills/<name>/SKILL.md
 *
 * Note: Umeda's `prepareSharedProjectSkillLinks` also links `{cwd}/.claude/skills/*`
 * into `{cwd}/.agents/skills/*`, so Claude-authored project skills are discovered
 * transparently through `.agents/skills`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type {
  AgentCustomization,
  ListCustomizationsOptions,
  ListCustomizationsResult,
} from '../../types/customizations.js';
import { scanCustomizationSources, type SourceDef } from '../shared/customization-scanner.js';

const WORKSPACE_SKILL_DIR_NAMES = ['.agents', '.agent', '_agents', '_agent'] as const;

function canonicalDirectory(dir: string): string {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved)) return resolved;
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isExistingDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function hasGitMarker(dir: string): boolean {
  try {
    const marker = fs.statSync(path.join(dir, '.git'));
    return marker.isDirectory() || marker.isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

function findNearestGitRoot(workingDir: string): string | null {
  let current = canonicalDirectory(workingDir);
  while (true) {
    if (hasGitMarker(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function workspaceAncestors(workingDir: string): string[] {
  const start = canonicalDirectory(workingDir);
  const repoRoot = findNearestGitRoot(start);
  const result: string[] = [];
  let current = start;

  while (true) {
    result.push(current);
    if (!repoRoot || current === repoRoot) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return result;
}

export function buildAntigravitySources(
  workingDirs: string[],
  homeDir = os.homedir(),
): SourceDef[] {
  const sources: SourceDef[] = [];
  const seen = new Set<string>();

  const addUserSource = (dir: string): void => {
    const key = `user\0${canonicalDirectory(dir)}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({
      engine: 'antigravity',
      kind: 'skill',
      scope: 'user',
      dir,
      maxSkillDepth: 1,
    });
  };

  // Shared cross-engine root precedes ~/.gemini/config/skills so canonical
  // ~/.agents/skills paths win deduplication when symlinked across both.
  addUserSource(path.join(homeDir, '.agents', 'skills'));
  addUserSource(path.join(homeDir, '.gemini', 'config', 'skills'));

  for (const input of workingDirs) {
    if (!input || !path.isAbsolute(input) || !isExistingDirectory(input)) continue;
    const workingDir = path.resolve(input);
    const scanRoot = canonicalDirectory(input);
    const projectBoundary = findNearestGitRoot(scanRoot) ?? scanRoot;

    const addProjectSource = (dir: string): void => {
      const key = `repo\0${workingDir}\0${canonicalDirectory(dir)}`;
      if (seen.has(key)) return;
      seen.add(key);
      sources.push({
        engine: 'antigravity',
        kind: 'skill',
        scope: 'repo',
        dir,
        workingDir,
        skillContainWithin: projectBoundary,
        maxSkillDepth: 1,
      });
    };

    for (const ancestor of workspaceAncestors(scanRoot)) {
      for (const rootName of WORKSPACE_SKILL_DIR_NAMES) {
        addProjectSource(path.join(ancestor, rootName, 'skills'));
      }
    }
  }

  return sources;
}

function dedupeAntigravityItems(items: AgentCustomization[]): AgentCustomization[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = [item.scope, item.workingDir ?? '', canonicalDirectory(item.absolutePath)].join('\0');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function scanAntigravityCustomizations(
  opts: ListCustomizationsOptions & { homeDir?: string },
): Promise<ListCustomizationsResult> {
  if (opts.kinds && opts.kinds.length > 0 && !opts.kinds.includes('skill')) {
    return { items: [], errors: [] };
  }

  const result = scanCustomizationSources(
    buildAntigravitySources(opts.workingDirs ?? [], opts.homeDir),
    null,
  );
  const deduped = dedupeAntigravityItems(result.items);
  // Stable sort preserves discovery precedence for equal (scope, name):
  // closer workspace ancestor beats farther ancestor, and ~/.agents/skills beats ~/.gemini/config/skills.
  const indexed = deduped.map((item, index) => ({ item, index }));
  indexed.sort((a, b) => {
    if (a.item.scope !== b.item.scope) return a.item.scope.localeCompare(b.item.scope);
    if (a.item.name !== b.item.name) return a.item.name.localeCompare(b.item.name);
    return a.index - b.index;
  });
  result.items = indexed.map((entry) => entry.item);
  return result;
}
