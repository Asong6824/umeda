/**
 * Umeda 不下载 Agent 运行时：Claude Code、Codex、Pi 只使用本机已有的程序。
 *
 * 查找顺序（dev 与正式包相同）：
 *   1. 环境变量指定的路径（CINDY_DEV_CODEX_PACKAGE / UMEDA_CLAUDE_PATH / UMEDA_PI_PATH）；
 *   2. 本机常见安装位置（Homebrew / npm 全局 / 官方安装器 / ChatGPT 自带 codex-cli）；
 *   3. 之前已下载并校验过的副本（userData/<installSubdir>/<version>/ 带 .verified）。
 * 都找不到时返回 null，调用方报 `not_installed`，不再联网下载。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_BINARY_LAYOUT, type AgentBinaryKind } from './binaryStatus.js';
import { findLocalCodexBinary, localCodexPackageCandidates } from './dev-fallback.js';

export const NOT_INSTALLED_ERROR = 'not_installed';

function isExecutable(candidate: string): boolean {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 本机常见安装位置；不读 PATH，避免 GUI 启动时环境不同导致结果漂移。 */
export function localRuntimeCandidates(
  kind: Exclude<AgentBinaryKind, 'codex'>,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = os.homedir(),
  systemDirs: readonly string[] = ['/opt/homebrew/bin', '/usr/local/bin'],
): string[] {
  const exe = platform === 'win32' ? '.exe' : '';
  const name = kind === 'claude-code' ? 'claude' : 'pi';
  const override = kind === 'claude-code' ? env.UMEDA_CLAUDE_PATH : env.UMEDA_PI_PATH;
  const candidates = override ? [path.resolve(override)] : [];
  if (platform === 'win32') {
    const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    candidates.push(path.join(home, '.local', 'bin', `${name}${exe}`), path.join(appData, 'npm', `${name}.cmd`));
    return candidates;
  }
  candidates.push(
    path.join(home, '.local', 'bin', name),
    ...(kind === 'claude-code' ? [path.join(home, '.claude', 'local', 'claude')] : []),
    ...systemDirs.map(dir => path.join(dir, name)),
    path.join(home, '.npm-global', 'bin', name),
  );
  return candidates;
}

/** 之前由旧版下载并校验过的副本（只读复用，不再更新）。 */
export function findVerifiedInstall(kind: AgentBinaryKind, userDataDir: string): string | null {
  const layout = AGENT_BINARY_LAYOUT[kind];
  const root = path.join(userDataDir, layout.installSubdir);
  let versions: string[];
  try {
    versions = fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, entry.name, '.verified')))
      .map(entry => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    return null;
  }
  for (const version of versions) {
    const binary = path.join(root, version, layout.binaryName);
    if (isExecutable(binary)) return binary;
  }
  return null;
}

export function findLocalRuntime(
  kind: AgentBinaryKind,
  userDataDir: string,
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; home?: string; systemDirs?: readonly string[] } = {},
): string | null {
  const installed = kind === 'codex'
    ? findLocalCodexBinary(localCodexPackageCandidates(options.env, options.platform, options.home))
    : localRuntimeCandidates(kind, options.env, options.platform, options.home, options.systemDirs)
      .find(isExecutable) ?? null;
  return installed ?? findVerifiedInstall(kind, userDataDir);
}
