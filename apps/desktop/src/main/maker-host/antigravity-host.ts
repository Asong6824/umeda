/**
 * Antigravity CLI (`agy acp`) desktop host assembly.
 *
 * Responsibilities:
 *  - Discover the local `agy` executable (env override → ~/.local/bin/agy → Homebrew → PATH)
 *  - Expose an AuthAdapter reflecting local `agy` login state
 *  - Forward Umeda's local HTTP MCP bridge (when available) to `agy acp` via `mcpServers`
 *  - Project live ACP-discovered models into `active-catalog` under the standalone
 *    `antigravity` provider so ModelSelector / capabilities / session persistence work seamlessly
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  AntigravityAgent,
  DEFAULT_ANTIGRAVITY_MODELS,
  type AcpAntigravityTierMeta,
  type AcpMcpServer,
  type AgentDeps,
  type AntigravityDiscoveredCatalog,
  type AuthAdapter,
  type AuthLoginOptions,
  type AuthState,
  type Logger,
  type McpProvider,
  type ModelDescriptor,
} from '@umeda/maker-core';
import type { CatalogModel } from '@umeda/model-providers';

import { getPiExtraSpawnConfig } from '../mcp-integrations/piEnvironment.js';
import { createLogger } from '../logger.js';
import {
  parseAgyUsageJson,
  type AntigravitySubscriptionUsageSnapshot,
} from '../../shared/antigravityUsage.js';
import { setAntigravityModels } from './active-catalog.js';

const execFileAsync = promisify(execFile);
const AGY_USAGE_TIMEOUT_MS = 15_000;
const AGY_USAGE_MAX_BUFFER_BYTES = 1024 * 1024;

const log = createLogger('antigravity-host');

let cachedAuthState: AuthState | null = null;
let cachedTier: AcpAntigravityTierMeta | null = null;
let cachedBinaryPath: string | null = null;
let cachedAgentVersion: string | null = null;
let activeLoginProcess: ReturnType<typeof spawn> | null = null;
let loginCancelledByUser = false;

export interface AntigravityHostStatus {
  installed: boolean;
  connected: boolean;
  binaryPath: string | null;
  version: string | null;
  tier: AcpAntigravityTierMeta | null;
}

export function isAntigravityConnected(): boolean {
  const binaryPath = cachedBinaryPath ?? resolveAntigravityBinaryPath();
  if (!binaryPath || !isExecutableFile(binaryPath)) return false;
  if (cachedAuthState !== null) return cachedAuthState.authenticated;
  return true;
}

export function getAntigravityHostStatus(): AntigravityHostStatus {
  const binaryPath = cachedBinaryPath ?? resolveAntigravityBinaryPath();
  const installed = Boolean(binaryPath && isExecutableFile(binaryPath));
  return {
    installed,
    connected: installed && (cachedAuthState === null ? true : cachedAuthState.authenticated),
    binaryPath: installed ? binaryPath : null,
    version: cachedAgentVersion,
    tier: cachedTier,
  };
}

/**
 * 调用本机 `agy usage --json` 读取 Antigravity 账号配额快照。
 * - 返回 `'empty'` 表示 CLI 明确报告当前无配额组；
 * - 未安装 / 未登录 / 命令失败 / 输出无法识别时抛出错误，由上层 reader 退避并保留缓存。
 */
export async function readAntigravityCliUsage(): Promise<
  AntigravitySubscriptionUsageSnapshot | 'empty'
> {
  const binaryPath = cachedBinaryPath ?? resolveAntigravityBinaryPath();
  if (!binaryPath || !isExecutableFile(binaryPath)) {
    throw new Error('Antigravity CLI (agy) binary not found');
  }
  const { stdout } = await execFileAsync(binaryPath, ['usage', '--json'], {
    cwd: os.homedir(),
    timeout: AGY_USAGE_TIMEOUT_MS,
    maxBuffer: AGY_USAGE_MAX_BUFFER_BYTES,
    windowsHide: true,
  });
  const text = typeof stdout === 'string' ? stdout.trim() : '';
  if (!text) {
    throw new Error('agy usage --json returned empty stdout');
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch {
    throw new Error('agy usage --json returned non-JSON output');
  }
  const snapshot = parseAgyUsageJson(parsedJson, Date.now(), {
    tierName: cachedTier?.name ?? null,
  });
  if (snapshot) return snapshot;
  const status =
    parsedJson && typeof parsedJson === 'object' && 'status' in parsedJson
      ? String((parsedJson as { status?: unknown }).status ?? '').toUpperCase()
      : '';
  const groups =
    parsedJson && typeof parsedJson === 'object'
      ? ((parsedJson as { command?: { data?: { groups?: unknown } }; data?: { groups?: unknown } }).command?.data?.groups
        ?? (parsedJson as { data?: { groups?: unknown } }).data?.groups)
      : undefined;
  if (status === 'SUCCESS' && Array.isArray(groups) && groups.length === 0) {
    return 'empty';
  }
  throw new Error('agy usage --json returned unrecognized usage payload');
}

/** Reset cached Antigravity host state (used in unit tests). */
export function resetAntigravityHostStateForTests(): void {
  cachedAuthState = null;
  cachedTier = null;
  cachedBinaryPath = null;
  cachedAgentVersion = null;
  activeLoginProcess = null;
  loginCancelledByUser = false;
}

function isExecutableFile(candidate: string): boolean {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve the local `agy` CLI binary path synchronously.
 * Returns null when `agy` is not installed, allowing graceful degradation (like Pi).
 */
export function resolveAntigravityBinaryPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = os.homedir(),
): string | null {
  const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const candidates: string[] = [];

  for (const key of ['UMEDA_AGY_PATH', 'AGY_BINARY_PATH']) {
    const val = env[key]?.trim();
    if (val) candidates.push(val);
  }

  candidates.push(
    path.join(homeDir, '.local', 'bin', exeName),
    path.join('/opt/homebrew/bin', exeName),
    path.join('/usr/local/bin', exeName),
  );

  const pathEnv = env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (trimmed) candidates.push(path.join(trimmed, exeName));
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function descriptorToCatalogModel(model: ModelDescriptor): CatalogModel {
  return {
    id: model.id,
    name: model.displayName,
    ...(model.description ? { description: model.description } : {}),
    contextWindow: model.contextWindow,
    efforts: [...model.efforts],
    ...(model.effortDisplayNames ? { effortDisplayNames: { ...model.effortDisplayNames } } : {}),
    defaultEffort: model.defaultEffort,
    ...(model.effortsUnknown ? { effortsUnknown: true } : {}),
    ...(model.group ? { group: model.group } : {}),
    ...(model.sortOrder !== undefined ? { sortOrder: model.sortOrder } : {}),
    defaultEnabled: model.defaultEnabled ?? true,
    ...(model.newSessionDefault ? { newSessionDefault: [...model.newSessionDefault] } : {}),
    ...(model.supportsImageInput !== undefined ? { supportsImageInput: model.supportsImageInput } : {}),
  };
}

export function publishAntigravityModelsToCatalog(
  models: readonly ModelDescriptor[],
  meta?: { tierName?: string | null },
): void {
  const effective = models.length > 0 ? models : DEFAULT_ANTIGRAVITY_MODELS;
  setAntigravityModels(effective.map(descriptorToCatalogModel), meta);
}

export interface AntigravityAuthAdapterHooks {
  logoutViaAcp?: () => Promise<boolean>;
  onAuthChanged?: () => void;
  ensureSharedGlobalSkills?: () => Promise<void>;
}

export function createDesktopAntigravityAuthAdapter(
  binaryPath: string,
  hooks: AntigravityAuthAdapterHooks = {},
): AuthAdapter {
  cachedBinaryPath = binaryPath;
  return {
    async getState(): Promise<AuthState> {
      if (!isExecutableFile(binaryPath)) {
        cachedAuthState = {
          authenticated: false,
          errorReason: 'Antigravity CLI (agy) binary not found',
        };
        return cachedAuthState;
      }
      if (cachedAuthState !== null) {
        return cachedAuthState;
      }
      // Antigravity CLI manages its own OS keyring/OAuth cache; report optimistic ready
      // once installed and update precisely when live discovery / session handshake runs.
      return {
        authenticated: true,
        authSource: 'oauth',
        ...(cachedTier?.name ? { identity: cachedTier.name } : {}),
      };
    },
    async getAuthEnv(): Promise<Record<string, string>> {
      await hooks.ensureSharedGlobalSkills?.();
      return {};
    },
    async triggerLogin(opts?: AuthLoginOptions): Promise<AuthState> {
      if (!isExecutableFile(binaryPath)) {
        return { authenticated: false, errorReason: 'Antigravity CLI (agy) not installed' };
      }
      loginCancelledByUser = false;
      return new Promise<AuthState>((resolve) => {
        const child = spawn(binaryPath, ['acp', '--login'], {
          cwd: os.homedir(),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        activeLoginProcess = child;
        let stderr = '';
        child.stdout?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          opts?.onProgress?.(`stdout:${text}`);
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (stderr.length < 1000) stderr += text;
          opts?.onProgress?.(`stderr:${text}`);
        });
        child.on('error', (err) => {
          if (activeLoginProcess === child) activeLoginProcess = null;
          cachedAuthState = { authenticated: false, errorReason: err.message };
          resolve(cachedAuthState);
        });
        child.on('close', (code) => {
          if (activeLoginProcess === child) activeLoginProcess = null;
          if (loginCancelledByUser) {
            cachedAuthState = { authenticated: false, errorReason: 'login_cancelled' };
            resolve(cachedAuthState);
            return;
          }
          if (code === 0) {
            cachedAuthState = {
              authenticated: true,
              authSource: 'oauth',
              ...(cachedTier?.name ? { identity: cachedTier.name } : {}),
            };
            hooks.onAuthChanged?.();
          } else {
            cachedAuthState = {
              authenticated: false,
              errorReason: stderr.trim() || `agy login exited with code ${code ?? 'null'}`,
            };
          }
          resolve(cachedAuthState);
        });
      });
    },
    cancelLogin(): void {
      loginCancelledByUser = true;
      if (activeLoginProcess) {
        try { activeLoginProcess.kill('SIGTERM'); } catch { /* ignore */ }
        activeLoginProcess = null;
      }
    },
    async logout(): Promise<void> {
      await hooks.logoutViaAcp?.().catch(() => false);
      cachedTier = null;
      cachedAuthState = {
        authenticated: false,
        errorReason: 'signed_out',
      };
      setAntigravityModels(
        DEFAULT_ANTIGRAVITY_MODELS.map(descriptorToCatalogModel),
        { tierName: null },
      );
      hooks.onAuthChanged?.();
    },
  };
}

export interface BuildAntigravityAgentOpts {
  logger: Logger;
  mcpProviders?: McpProvider[];
  onCatalogUpdated?: () => void;
  getDisabledSkillPaths?: AgentDeps['getDisabledSkillPaths'];
  getManagedSkills?: AgentDeps['getManagedSkills'];
  scanLocalCustomizations?: AgentDeps['scanLocalCustomizations'];
  ensureSharedGlobalSkills?: () => Promise<void>;
}

export function buildAntigravityAgent(opts: BuildAntigravityAgentOpts): AntigravityAgent | null {
  const binaryPath = resolveAntigravityBinaryPath();
  if (!binaryPath) {
    log.info('agy binary not found; Antigravity agent disabled');
    return null;
  }

  log.info('Registering Antigravity agent', { binaryPath });
  cachedBinaryPath = binaryPath;
  publishAntigravityModelsToCatalog(DEFAULT_ANTIGRAVITY_MODELS);

  let agentRef: AntigravityAgent | null = null;
  const auth = createDesktopAntigravityAuthAdapter(binaryPath, {
    logoutViaAcp: async () => (agentRef ? agentRef.logoutViaAcp() : false),
    onAuthChanged: () => opts.onCatalogUpdated?.(),
    ensureSharedGlobalSkills: opts.ensureSharedGlobalSkills,
  });

  const agent = new AntigravityAgent(
    {
      binaryPath,
      auth,
      runtimeConfig: {},
      logger: opts.logger.child('antigravity'),
      ...(opts.getDisabledSkillPaths ? { getDisabledSkillPaths: opts.getDisabledSkillPaths } : {}),
      ...(opts.getManagedSkills ? { getManagedSkills: opts.getManagedSkills } : {}),
      ...(opts.scanLocalCustomizations ? { scanLocalCustomizations: opts.scanLocalCustomizations } : {}),
    },
    {
      resolveMcpServers: async ({
        sessionId,
        sessionInstanceId,
        workingDir,
        vendorOptions,
        memoryScopeKey,
        botMcpPolicy,
      }) => {
        if (!opts.mcpProviders || opts.mcpProviders.length === 0) return { servers: [] };
        // Reuse Desktop's streamable-HTTP MCP bridge so Antigravity can access Umeda/KOS host tools.
        let disposeSessionCtx: (() => void) | undefined;
        try {
          const extra = await getPiExtraSpawnConfig(
            opts.mcpProviders,
            opts.logger.child('antigravity-mcp'),
            {
              agentKind: 'antigravity',
              sessionId,
              ...(sessionInstanceId ? { sessionInstanceId } : {}),
              workingDir,
              ...(vendorOptions ? { vendorOptions } : {}),
              ...(memoryScopeKey ? { memoryScopeKey } : {}),
              ...(botMcpPolicy ? { botMcpPolicy } : {}),
            },
          );
          disposeSessionCtx = extra?.disposeSessionCtx;
          if (!extra?.mcpBridge?.servers?.length) {
            disposeSessionCtx?.();
            return { servers: [] };
          }
          const token = extra.mcpBridge.token;
          const servers: AcpMcpServer[] = [];
          for (const srv of extra.mcpBridge.servers) {
            if (!srv.url) continue;
            // Only forward local host HTTP bridge servers (remote servers with secret env headers
            // are already configured in ~/.gemini/config/mcp_config.json or handled separately).
            if (srv.remote) continue;
            servers.push({
              type: 'http',
              name: srv.name,
              url: srv.url,
              ...(token ? { headers: [{ name: 'Authorization', value: `Bearer ${token}` }] } : {}),
            });
          }
          if (servers.length === 0) {
            disposeSessionCtx?.();
            return { servers: [] };
          }
          return {
            servers,
            ...(disposeSessionCtx ? { dispose: disposeSessionCtx } : {}),
          };
        } catch (err) {
          try {
            disposeSessionCtx?.();
          } catch {
            /* best-effort cleanup */
          }
          log.warn('Failed to resolve host MCP bridge for Antigravity session', {
            error: err instanceof Error ? err.message : String(err),
          });
          return { servers: [] };
        }
      },
      onModelsDiscovered: (catalog: AntigravityDiscoveredCatalog) => {
        if (catalog.tier) {
          cachedTier = catalog.tier;
        }
        if (catalog.agentInfo?.version) {
          cachedAgentVersion = catalog.agentInfo.version;
        }
        const identity = cachedTier?.name ?? catalog.agentInfo?.title ?? catalog.agentInfo?.name;
        cachedAuthState = {
          authenticated: true,
          authSource: 'oauth',
          ...(identity ? { identity } : {}),
        };
        if (catalog.models.length > 0) {
          publishAntigravityModelsToCatalog(catalog.models, {
            tierName: cachedTier?.name ?? null,
          });
          opts.onCatalogUpdated?.();
        }
      },
    },
  );
  agentRef = agent;

  return agent;
}
