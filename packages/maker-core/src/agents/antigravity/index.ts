/**
 * AntigravityAgent — Google Antigravity CLI (`agy acp`) adapter implementing BaseAgent.
 *
 * Drives `agy acp` over Agent Client Protocol (JSON-RPC 2.0 on stdio):
 *   - Multi-turn streaming text + thinking + tool calls + results
 *   - Interactive permission approval via Maker's InteractionResolver
 *   - Session resume (`session/resume` / `session/load`)
 *   - Mid-session model, thinking effort, permission mode, and plan mode switching
 *   - Mid-turn cancellation (`session/cancel`) and steering
 *   - Host MCP server forwarding through `session/new` `mcpServers`
 *   - Startup failure cleanup contract (`AgentStartupStoppedError` / `AgentNotAuthenticatedError`)
 */

import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  AgentNotAuthenticatedError,
  AgentStartupStoppedError,
  BaseAgent,
  LOCAL_AGENT_CLIENT,
  type AgentDeps,
  type AgentSessionHandle,
  type AgentSessionTeardownOptions,
  type BotRuntimeMcpPolicy,
  type OneShotOptions,
  type RefreshLocalModelsOptions,
  type SendOptions,
  type StartSessionOptions,
} from '../base-agent.js';
import { createAsyncQueue } from '../shared/async-queue.js';
import {
  resolveAllowedManagedSkills,
  snapshotManagedSkillGrants,
} from '../shared/managed-skill-policy.js';
import {
  canonicalSkillPath,
  currentDisabledSkillLaunchPaths,
  snapshotDisabledSkillLaunch,
} from '../shared/skill-activation.js';
import { NotSupportedError, type Capabilities, type ModelDescriptor } from '../../types/capabilities.js';
import type { AgentKind, Effort, PermissionMode, UserMessage } from '../../types/common.js';
import type {
  ListCustomizationsOptions,
  ListCustomizationsResult,
} from '../../types/customizations.js';
import type {
  AgentEvent,
  ForkSdkSessionOptions,
  ForkSdkSessionResult,
  InteractionRequest,
  InteractionResolver,
  RewindCommitOptions,
  RewindCommitResult,
  RewindFilesResult,
  UsageSnapshot,
} from '../../types/events.js';
import type {
  AgentBuiltinCommand,
  AgentSkillCommand,
  ListAgentSkillsOptions,
  ListAgentSkillsResult,
} from '../../types/palette.js';
import { ANTIGRAVITY_AGENT_COMMANDS } from './commands.js';
import { scanAntigravityCustomizations } from './customization-scanner.js';
import {
  AcpClient,
  AcpRpcError,
  createAcpStdioTransport,
  type AcpStdioTransportOptions,
  type AcpTransport,
} from './acp-client.js';
import type {
  AcpAntigravityTierMeta,
  AcpContentBlock,
  AcpInitializeResult,
  AcpJsonRpcNotification,
  AcpJsonRpcRequest,
  AcpMcpServer,
  AcpRequestPermissionParams,
  AcpRequestPermissionResult,
  AcpSessionConfigOption,
  AcpSessionForkResult,
  AcpSessionLoadResult,
  AcpSessionNewResult,
  AcpSessionPromptResult,
  AcpSessionUpdateNotificationParams,
} from './acp-types.js';
import {
  createAcpTranslatorState,
  extractAcpModelsFromSession,
  normalizeToolName,
  resetTranslatorTurn,
  resetTranslatorUsage,
  selectAcpPermissionOutcome,
  snapshotTranslatorUsage,
  translateAcpSessionUpdate,
  translateAcpTurnCompleted,
} from './translator.js';

const ACP_PROTOCOL_VERSION = 1;
const CLIENT_INFO = {
  name: 'umeda',
  title: 'Umeda',
  version: '1.0.0',
};

/**
 * Wire metadata accepted by `agy acp` (CLI 1.5.28+) on `session/fork` to branch
 * immediately after the turn containing `messageId` (step-keyed ID emitted on
 * `agent_message_chunk` / `agent_thought_chunk`).
 */
export function buildAntigravityForkMeta(messageId: string): Record<string, unknown> {
  return {
    jetbrains: {
      air: {
        fork: {
          messageId,
        },
      },
    },
  };
}

const ANTIGRAVITY_FORK_NON_FALLBACK_INTERNAL_RE =
  /\b(?:unauthorized|forbidden|permission denied|access denied|token expired|401|session_running|already running|in progress|busy|rate[_ -]?limit|quota|too many requests|429|502|503|504|timed? ?out|deadline exceeded|temporarily unavailable|service unavailable|connection refused|econnrefused|econnreset|etimedout|network error)\b/i;

const ANTIGRAVITY_FORK_REJECTION_INTERNAL_RE =
  /\b(?:forking is not supported|fork(?:ing)? (?:is )?(?:not supported|unsupported|unavailable|disallowed|not allowed)|cannot fork|can't fork|unable to fork|failed to fork (?:session|conversation)|fork point|message not found|step not found|turn not found|conversation not found|session not found|unknown step|invalid step)\b/i;

/**
 * True when an Antigravity ACP per-turn fork failed specifically because the
 * fork point, conversation state (e.g. conversations that invoked subagents),
 * or native fork method is unavailable, allowing host orchestration to fall
 * back cleanly to `nativeContextReset` / history recovery without masking
 * auth, running, or transient backend/transport errors.
 */
export function isAntigravityForkFallbackError(err: unknown): boolean {
  if (!err || isAuthError(err)) return false;
  if (err instanceof NotSupportedError) return true;
  if (err instanceof AcpRpcError) {
    if (err.method && err.method !== 'session/fork') return false;
    if (err.code === -32602 || err.code === -32002 || err.code === -32601) return true;
    if (err.code === -32603) {
      return (
        !ANTIGRAVITY_FORK_NON_FALLBACK_INTERNAL_RE.test(err.message) &&
        ANTIGRAVITY_FORK_REJECTION_INTERNAL_RE.test(err.message)
      );
    }
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return code === 'ANTIGRAVITY_REWIND_ANCHOR_MISSING';
}

/** Fallback models shown before live `agy acp` discovery completes. */
export const DEFAULT_ANTIGRAVITY_MODELS: readonly ModelDescriptor[] = [
  {
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    description: 'Antigravity flagship reasoning model',
    contextWindow: 1_000_000,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    group: 'google',
    sortOrder: 1,
    defaultEnabled: true,
    newSessionDefault: ['antigravity'],
    supportsImageInput: true,
  },
  {
    id: 'gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    description: 'Antigravity frontier model',
    contextWindow: 1_000_000,
    efforts: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'high',
    group: 'google',
    sortOrder: 2,
    defaultEnabled: true,
    supportsImageInput: true,
  },
  {
    id: 'gemini-4-hydrogen',
    displayName: 'Gemini 4 Hydrogen',
    description: 'Antigravity fast general model',
    contextWindow: 1_000_000,
    efforts: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
    group: 'google',
    sortOrder: 3,
    defaultEnabled: true,
    supportsImageInput: true,
  },
];

export interface AntigravityDiscoveredCatalog {
  models: ModelDescriptor[];
  currentModelId: string | null;
  agentInfo?: AcpInitializeResult['agentInfo'];
  authMethods?: AcpInitializeResult['authMethods'];
  tier?: AcpAntigravityTierMeta;
}

export interface AntigravityMcpServersResolution {
  servers: AcpMcpServer[];
  dispose?: () => void;
}

export interface AntigravityAgentOptions {
  /** Override stdio transport creation (used in unit tests with in-memory fakes). */
  createTransport?: (opts: AcpStdioTransportOptions) => AcpTransport;
  /** Optional MCP servers resolved by the host for a concrete session. */
  resolveMcpServers?: (ctx: {
    sessionId?: string;
    sessionInstanceId?: string;
    workingDir: string;
    agentKind: AgentKind;
    vendorOptions?: Record<string, unknown>;
    memoryScopeKey?: string;
    botMcpPolicy?: BotRuntimeMcpPolicy;
  }) =>
    | Promise<AcpMcpServer[] | AntigravityMcpServersResolution>
    | AcpMcpServer[]
    | AntigravityMcpServersResolution;
  /** Callback invoked whenever live ACP discovery observes available models. */
  onModelsDiscovered?: (catalog: AntigravityDiscoveredCatalog) => void;
  /** Extra CLI args passed after `acp`. */
  extraArgs?: string[];
  /** Override working directory used by `refreshLocalModels` probe. */
  probeCwd?: string;
  /** Override home directory for skill discovery (used in unit tests). */
  homeDir?: string;
}

function isAuthErrorMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('not authenticated') ||
    lower.includes('unauthenticated') ||
    lower.includes('authentication required') ||
    lower.includes('login required') ||
    lower.includes('sign in') ||
    lower.includes('please log in') ||
    lower.includes('invalid_grant')
  );
}

function isAuthError(err: unknown): boolean {
  if (err instanceof AgentNotAuthenticatedError) return true;
  if (err instanceof AcpRpcError) {
    // ACP uses -32000 / auth_required style errors for unauthenticated requests
    if (isAuthErrorMessage(err.message)) return true;
  }
  if (err instanceof Error && isAuthErrorMessage(err.message)) return true;
  return false;
}

function mapPermissionModeToAcpMode(
  permissionMode: PermissionMode,
  planMode: boolean,
  availableModes: readonly { id: string }[],
): string | null {
  const ids = new Set(availableModes.map((m) => m.id));
  const pick = (...candidates: string[]): string | null => {
    for (const c of candidates) {
      if (ids.size === 0 || ids.has(c)) return c;
    }
    return null;
  };
  if (planMode || permissionMode === 'plan') {
    return pick('plan', 'architect');
  }
  if (permissionMode === 'auto') {
    return pick('auto', 'default');
  }
  if (permissionMode === 'acceptEdits') {
    return pick('accept-edits', 'acceptEdits', 'auto-edit');
  }
  if (permissionMode === 'bypassPermissions') {
    return pick('bypass', 'yolo', 'auto', 'accept-edits', 'default');
  }
  return pick('default', 'ask', 'code');
}

async function userMessageToAcpBlocks(
  message: UserMessage,
  imageSupported: boolean,
): Promise<AcpContentBlock[]> {
  if (typeof message.content === 'string') {
    return [{ type: 'text', text: message.content }];
  }
  const blocks: AcpContentBlock[] = [];
  for (const part of message.content) {
    if (part.type === 'text') {
      if (part.text.length > 0) blocks.push({ type: 'text', text: part.text });
      continue;
    }
    if (part.type === 'image') {
      if (imageSupported) {
        try {
          const bytes = await fs.readFile(part.path);
          const ext = path.extname(part.path).toLowerCase();
          const mimeType =
            part.mimeType ??
            (ext === '.jpg' || ext === '.jpeg'
              ? 'image/jpeg'
              : ext === '.webp'
                ? 'image/webp'
                : ext === '.gif'
                  ? 'image/gif'
                  : 'image/png');
          blocks.push({
            type: 'image',
            data: bytes.toString('base64'),
            mimeType,
          });
          continue;
        } catch {
          // Fall through to text path hint if file could not be read
        }
      }
      blocks.push({ type: 'text', text: `[Attached image: ${part.path}]` });
      continue;
    }
    if (part.type === 'file') {
      blocks.push({
        type: 'resource_link',
        uri: `file://${part.path}`,
        name: path.basename(part.path),
        ...(part.mimeType ? { mimeType: part.mimeType } : {}),
      });
      continue;
    }
    if (part.type === 'mention') {
      blocks.push({
        type: 'resource_link',
        uri: `file://${part.path}`,
        name: part.name || path.basename(part.path),
      });
    }
  }
  if (blocks.length === 0) blocks.push({ type: 'text', text: '' });
  return blocks;
}

function normalizeSpawnEnv(extra: Record<string, string | undefined>): Record<string, string | undefined> {
  return {
    ...process.env,
    ...extra,
  };
}

function normalizeAdditionalDirectories(dirs: readonly string[] | undefined, cwd: string): string[] {
  if (!dirs || dirs.length === 0) return [];
  const resolvedCwd = path.resolve(cwd);
  const seen = new Set<string>([resolvedCwd]);
  const out: string[] = [];
  for (const raw of dirs) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(trimmed);
  }
  return out;
}

interface StagedAntigravitySkillsDir {
  dir: string;
  dispose: () => Promise<void>;
}

function sanitizeStagedSkillDirName(rawName: string, fallbackIndex: number): string {
  const cleaned = rawName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned || `skill-${fallbackIndex}`;
}

/**
 * Stage managed / bot-owned skills into a temporary workspace directory whose
 * `.agents/skills/<name>/` entries are self-contained real directories.
 *
 * `agy acp` rejects symlinks in `additionalDirectories` that point outside the
 * directory boundary, so copying with `dereference: true` ensures `agy` loads
 * Umeda built-in and approved plugin skills natively.
 */
async function stageAntigravitySkillsDir(
  skills: ReadonlyArray<{ name: string; sourceDir: string }>,
  logger: AgentDeps['logger'],
): Promise<StagedAntigravitySkillsDir | null> {
  if (skills.length === 0) return null;
  const seenSources = new Set<string>();
  const uniqueSkills: Array<{ name: string; sourceDir: string }> = [];
  for (const entry of skills) {
    const key = canonicalSkillPath(entry.sourceDir);
    if (seenSources.has(key)) continue;
    seenSources.add(key);
    uniqueSkills.push(entry);
  }
  if (uniqueSkills.length === 0) return null;

  const stagingRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'umeda-agy-skills-'));
  const skillsRoot = path.join(stagingRoot, '.agents', 'skills');
  await fs.mkdir(skillsRoot, { recursive: true });

  const usedNames = new Set<string>();
  let stagedCount = 0;
  for (const [index, entry] of uniqueSkills.entries()) {
    const baseName = sanitizeStagedSkillDirName(entry.name, index);
    let destName = baseName;
    let suffix = 1;
    while (usedNames.has(destName.toLowerCase())) {
      destName = `${baseName}-${suffix++}`;
    }
    usedNames.add(destName.toLowerCase());
    try {
      await fs.cp(entry.sourceDir, path.join(skillsRoot, destName), {
        recursive: true,
        dereference: true,
      });
      stagedCount += 1;
    } catch (err) {
      logger.warn('antigravity failed to stage managed skill directory', {
        skill: entry.name,
        sourceDir: entry.sourceDir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (stagedCount === 0) {
    await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
    return null;
  }

  let disposePromise: Promise<void> | null = null;
  return {
    dir: stagingRoot,
    dispose: () => {
      if (!disposePromise) {
        disposePromise = fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => {});
      }
      return disposePromise;
    },
  };
}

function extractAntigravityTier(meta: unknown): AcpAntigravityTierMeta | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  const agy = (meta as Record<string, unknown>).antigravity;
  if (!agy || typeof agy !== 'object') return undefined;
  const tier = (agy as Record<string, unknown>).tier;
  if (!tier || typeof tier !== 'object') return undefined;
  const rec = tier as Record<string, unknown>;
  const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : undefined;
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : undefined;
  const upgradeUri = typeof rec.upgradeUri === 'string' && rec.upgradeUri.trim() ? rec.upgradeUri.trim() : undefined;
  if (!name && !id && !upgradeUri) return undefined;
  return { ...(name ? { name } : {}), ...(id ? { id } : {}), ...(upgradeUri ? { upgradeUri } : {}) };
}

export class AntigravityAgent extends BaseAgent {
  readonly kind: AgentKind = 'antigravity';
  readonly capabilities: Capabilities;
  private readonly agyOptions: AntigravityAgentOptions;

  constructor(deps: AgentDeps, options: AntigravityAgentOptions = {}) {
    super(deps);
    this.agyOptions = options;
    this.capabilities = this.buildCapabilities({
      switchModel: { supported: true },
      availableModels:
        deps.capabilityAdditions?.availableModels && deps.capabilityAdditions.availableModels.length > 0
          ? []
          : [...DEFAULT_ANTIGRAVITY_MODELS],
      hasFastMode: false,
      effort: { supported: true },
      effortLevels: [
        { id: 'low', displayName: 'Low' },
        { id: 'medium', displayName: 'Medium' },
        { id: 'high', displayName: 'High' },
        { id: 'xhigh', displayName: 'Extra High' },
      ],
      reasoningDisplay: ['full'],
      permissionModes: [
        { id: 'default', displayName: 'Default', description: 'Ask before risky actions' },
        { id: 'acceptEdits', displayName: 'Accept Edits', description: 'Auto-approve file edits' },
        { id: 'auto', displayName: 'Auto', description: 'Antigravity auto execution policy' },
        { id: 'bypassPermissions', displayName: 'Full Access', description: 'Auto-approve all tool calls' },
      ],
      setPermissionModeMidSession: { supported: true },
      planMode: { supported: true },
      multimodal: {
        text: { supported: true },
        image: { supported: true },
        file: { supported: true },
      },
      fork: { supported: true },
      rewind: { supported: true },
      abort: { supported: true },
      sameTurnSteer: { supported: true },
      memory: {
        supported: { supported: false, reason: 'not-implemented' },
      },
      extraDirs: { supported: true },
    });
  }

  private createClient(
    cwd: string,
    env: Record<string, string | undefined>,
    handlers: {
      onNotification?: (n: AcpJsonRpcNotification) => void;
      onServerRequest?: (r: AcpJsonRpcRequest) => Promise<unknown>;
      onClose?: () => void;
    },
  ): { client: AcpClient; transport: AcpTransport } {
    const args = ['acp', ...(this.agyOptions.extraArgs ?? [])];
    const transportOpts: AcpStdioTransportOptions = {
      binaryPath: this.deps.binaryPath,
      args,
      cwd,
      env,
      logger: this.deps.logger,
    };
    const transport = this.agyOptions.createTransport
      ? this.agyOptions.createTransport(transportOpts)
      : createAcpStdioTransport(transportOpts);

    const client = new AcpClient({
      transport,
      logger: this.deps.logger,
      onNotification: handlers.onNotification,
      onServerRequest: handlers.onServerRequest,
      onClose: () => handlers.onClose?.(),
    });
    return { client, transport };
  }

  private async handshakeInitialize(client: AcpClient): Promise<AcpInitializeResult> {
    return client.request<AcpInitializeResult>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
      clientInfo: CLIENT_INFO,
    });
  }

  private updateAvailableModels(discovered: AntigravityDiscoveredCatalog): void {
    if (discovered.models.length > 0) {
      this.capabilities.availableModels.splice(
        0,
        this.capabilities.availableModels.length,
        ...discovered.models,
      );
    }
    try {
      this.agyOptions.onModelsDiscovered?.(discovered);
    } catch (err) {
      this.deps.logger.warn('antigravity onModelsDiscovered callback failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  override listAgentCommands(): AgentBuiltinCommand[] {
    return [...ANTIGRAVITY_AGENT_COMMANDS];
  }

  override async listCustomizations(
    opts: ListCustomizationsOptions,
  ): Promise<ListCustomizationsResult> {
    const result = await (this.deps.scanLocalCustomizations
      ? this.deps.scanLocalCustomizations('antigravity', opts)
      : scanAntigravityCustomizations({
          ...opts,
          ...(this.agyOptions.homeDir ? { homeDir: this.agyOptions.homeDir } : {}),
        }));
    if (!opts.kinds || opts.kinds.includes('skill')) {
      result.items.push(
        ...(await this.deps.getManagedSkills?.() ?? [])
          .filter((skill) => skill.path)
          .map((skill) => ({
            engine: 'antigravity' as const,
            kind: 'skill',
            scope: 'user',
            name: skill.name,
            description: skill.description,
            absolutePath: path.dirname(skill.path!),
            mdPath: skill.path,
            enabled: skill.enabled,
          })),
      );
    }
    return result;
  }

  override async listAgentSkills(
    opts: ListAgentSkillsOptions,
  ): Promise<ListAgentSkillsResult> {
    // Antigravity is a local CLI engine; never expose local skills for remote SSH sessions.
    if (opts.remoteHostId) {
      return { skills: [] };
    }
    const [{ items, errors }, managed] = await Promise.all([
      scanAntigravityCustomizations({
        workingDirs: opts.workingDir ? [opts.workingDir] : [],
        kinds: ['skill'],
        ...(this.agyOptions.homeDir ? { homeDir: this.agyOptions.homeDir } : {}),
      }),
      this.deps.getManagedSkills?.().catch(() => []) ?? Promise.resolve([]),
    ]);

    const managedSkills: AgentSkillCommand[] = managed.map((skill) => {
      const { claudeCommandName, ...rest } = skill;
      void claudeCommandName;
      return { ...rest };
    });
    const scannedSkills: AgentSkillCommand[] = items
      .filter((it) => it.kind === 'skill' && it.enabled !== false)
      .map((it) => {
        const frontmatterName =
          typeof it.frontmatter?.name === 'string' ? it.frontmatter.name.trim() : '';
        return {
          kind: 'agent-skill' as const,
          name: frontmatterName || it.name,
          description: it.description,
          source: 'skill' as const,
          path: it.mdPath ?? path.join(it.absolutePath, 'SKILL.md'),
          scope: (it.scope === 'repo' ? 'repo' : 'user') as 'user' | 'repo',
          enabled: it.enabled ?? true,
        };
      });

    // Preserve precedence on same-name entries: repo skills precede user skills
    // (already ordered by scanAntigravityCustomizations) and managed skills retain
    // their attested built-in metadata so mergeCommands can prioritize them cleanly.
    const combined = [...managedSkills, ...scannedSkills].map((skill, index) => ({
      skill,
      index,
    }));
    combined.sort((a, b) => {
      const nameDiff = a.skill.name.localeCompare(b.skill.name);
      return nameDiff !== 0 ? nameDiff : a.index - b.index;
    });

    const out: ListAgentSkillsResult = {
      skills: combined.map((entry) => entry.skill),
    };
    if (errors.length > 0) out.errors = errors;
    return out;
  }

  override async refreshLocalModels(_options?: RefreshLocalModelsOptions): Promise<boolean> {
    const cwd = this.agyOptions.probeCwd ?? os.homedir();
    const env = normalizeSpawnEnv(await this.deps.auth.getAuthEnv());
    const { client } = this.createClient(cwd, env, {});
    try {
      const init = await this.handshakeInitialize(client);
      const created = await client.request<AcpSessionNewResult>('session/new', {
        cwd,
        mcpServers: [],
      });
      const extracted = extractAcpModelsFromSession({
        models: created.models,
        configOptions: created.configOptions,
      });
      this.updateAvailableModels({
        models: extracted.models,
        currentModelId: extracted.currentModelId,
        agentInfo: init.agentInfo,
        authMethods: init.authMethods,
        tier: extractAntigravityTier(created._meta),
      });
      if (created.sessionId && init.agentCapabilities?.sessionCapabilities?.close) {
        await client.request('session/close', { sessionId: created.sessionId }, { timeoutMs: 2_000 }).catch(() => {});
      }
      return extracted.models.length > 0;
    } catch (err) {
      this.deps.logger.warn('antigravity refreshLocalModels probe failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      await client.close('model-probe-complete').catch(() => {});
    }
  }

  override async forkSdkSession(opts: ForkSdkSessionOptions): Promise<ForkSdkSessionResult> {
    if (opts.remoteHostId) {
      throw new NotSupportedError('remoteFork', {
        supported: false,
        reason: 'platform-limited',
        message: 'Remote Antigravity sessions do not support local fork',
      });
    }
    if (!opts.sourceSdkSessionId) {
      throw new Error('Antigravity forkSdkSession requires sourceSdkSessionId');
    }
    const cwd = opts.workingDir || this.agyOptions.probeCwd || os.homedir();
    const env = normalizeSpawnEnv(
      await this.deps.auth.getAuthEnv({
        providerId: opts.providerId,
      }),
    );
    const { client } = this.createClient(cwd, env, {});
    try {
      const init = await this.handshakeInitialize(client);
      if (!init.agentCapabilities?.sessionCapabilities?.fork) {
        throw new NotSupportedError('fork', {
          supported: false,
          reason: 'sdk-missing',
          message: 'Installed Antigravity CLI does not support session/fork',
        });
      }
      const anchorMessageId = opts.upToMessageId?.trim() || undefined;
      const forked = await client.request<AcpSessionForkResult>('session/fork', {
        sessionId: opts.sourceSdkSessionId,
        cwd,
        mcpServers: [],
        ...(anchorMessageId ? { _meta: buildAntigravityForkMeta(anchorMessageId) } : {}),
      });
      if (!forked?.sessionId) {
        throw new Error('Antigravity ACP session/fork returned empty sessionId');
      }
      if (init.agentCapabilities?.sessionCapabilities?.close) {
        await client
          .request('session/close', { sessionId: forked.sessionId }, { timeoutMs: 2_000 })
          .catch(() => {});
      }
      return {
        newSdkSessionId: forked.sessionId,
        uuidMap: new Map<string, string>(),
        usedNativeForkAnchor: true,
      };
    } catch (err) {
      if (err instanceof NotSupportedError) throw err;
      if (isAuthError(err)) {
        throw new AgentNotAuthenticatedError(
          this.kind,
          err instanceof Error ? err.message : 'Antigravity CLI is not authenticated. Run `agy` to sign in.',
        );
      }
      throw err;
    } finally {
      await client.close('fork-complete').catch(() => {});
    }
  }

  async logoutViaAcp(): Promise<boolean> {
    const cwd = this.agyOptions.probeCwd ?? os.homedir();
    const env = normalizeSpawnEnv(await this.deps.auth.getAuthEnv().catch(() => ({})));
    const { client } = this.createClient(cwd, env, {});
    try {
      const init = await this.handshakeInitialize(client);
      if (!init.agentCapabilities?.auth?.logout) {
        return false;
      }
      await client.request('auth/logout', {});
      return true;
    } catch (err) {
      this.deps.logger.warn('antigravity ACP auth/logout failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      await client.close('logout-complete').catch(() => {});
    }
  }

  override async oneShot(prompt: string, opts?: OneShotOptions): Promise<string> {
    const cwd = os.homedir();
    const env = normalizeSpawnEnv(await this.deps.auth.getAuthEnv());
    let output = '';
    const { client } = this.createClient(cwd, env, {
      onNotification: (n) => {
        if (n.method !== 'session/update') return;
        const params = n.params as AcpSessionUpdateNotificationParams | undefined;
        const update = params?.update;
        if (update?.sessionUpdate === 'agent_message_chunk') {
          const content = update.content as AcpContentBlock | undefined;
          if (content && content.type === 'text' && typeof content.text === 'string') {
            output += content.text;
          }
        }
      },
      onServerRequest: async (req) => {
        if (req.method === 'session/request_permission') {
          const params = req.params as unknown as AcpRequestPermissionParams;
          return selectAcpPermissionOutcome(
            params?.options ?? [],
            { kind: 'permission', behavior: 'deny' },
            false,
          );
        }
        throw new Error(`Unsupported ACP callback in oneShot: ${req.method}`);
      },
    });

    try {
      await this.handshakeInitialize(client);
      const created = await client.request<AcpSessionNewResult>('session/new', {
        cwd,
        mcpServers: [],
      });
      if (opts?.model) {
        await client.request('session/set_model', {
          sessionId: created.sessionId,
          modelId: opts.model,
        }).catch(() => {});
      }
      await client.request<AcpSessionPromptResult>(
        'session/prompt',
        {
          sessionId: created.sessionId,
          prompt: [{ type: 'text', text: prompt }],
        },
        { timeoutMs: 60_000 },
      );
      return output.trim();
    } finally {
      await client.close('one-shot-complete').catch(() => {});
    }
  }

  async startSession(opts: StartSessionOptions): Promise<AgentSessionHandle> {
    const cwd = opts.workingDir;
    let authEnv: Record<string, string | undefined>;
    try {
      authEnv = await this.deps.auth.getAuthEnv({
        providerId: opts.providerId,
      });
    } catch (err) {
      throw new AgentStartupStoppedError(err);
    }

    const mutableVendorOptions: Record<string, unknown> = { ...(opts.vendorOptions ?? {}) };
    let mcpServers: AcpMcpServer[] = [];
    let disposeMcpServers: (() => void) | undefined;
    let mcpDisposed = false;
    const releaseMcpServers = (): void => {
      if (mcpDisposed) return;
      mcpDisposed = true;
      try {
        disposeMcpServers?.();
      } catch {
        /* best-effort cleanup */
      }
    };
    if (this.agyOptions.resolveMcpServers) {
      try {
        const resolved = await this.agyOptions.resolveMcpServers({
          sessionId: opts.sessionId,
          ...(opts.sessionInstanceId ? { sessionInstanceId: opts.sessionInstanceId } : {}),
          workingDir: cwd,
          agentKind: this.kind,
          vendorOptions: mutableVendorOptions,
          ...(opts.makerMemoryScopeKey ? { memoryScopeKey: opts.makerMemoryScopeKey } : {}),
          ...(opts.botRuntimeProfile?.mcpPolicy
            ? { botMcpPolicy: opts.botRuntimeProfile.mcpPolicy }
            : {}),
        });
        if (Array.isArray(resolved)) {
          mcpServers = resolved;
        } else {
          mcpServers = resolved.servers;
          disposeMcpServers = resolved.dispose;
        }
      } catch (err) {
        this.deps.logger.warn('antigravity resolveMcpServers failed; continuing without host MCPs', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const reviewMode = opts.reviewMode === true;
    const hostToolsOnly = opts[LOCAL_AGENT_CLIENT]?.hostToolsOnly === true;
    const disabledSkillLaunch = snapshotDisabledSkillLaunch(
      opts.remoteHostId || reviewMode ? [] : (this.deps.getDisabledSkillPaths?.() ?? []),
    );
    const managedSkillGrants = snapshotManagedSkillGrants(opts.botRuntimeProfile?.skillPolicy);
    let skillsToStage: Array<{ name: string; sourceDir: string }> = [];
    if (!opts.remoteHostId && !reviewMode && !hostToolsOnly) {
      const rawManagedSkills =
        (await this.deps.getManagedSkills?.().catch(() => [])) ?? [];
      const allowedManagedSkills = resolveAllowedManagedSkills(
        rawManagedSkills,
        managedSkillGrants,
        currentDisabledSkillLaunchPaths(disabledSkillLaunch),
      );
      skillsToStage = allowedManagedSkills.map((skill) => ({
        name: skill.name,
        sourceDir: path.dirname(skill.path),
      }));
      for (const ownSkill of opts.botRuntimeProfile?.skillPolicy?.ownSkills ?? []) {
        if (!ownSkill.path) continue;
        const sourceDir =
          path.basename(ownSkill.path).toLowerCase() === 'skill.md'
            ? path.dirname(ownSkill.path)
            : ownSkill.path;
        skillsToStage.push({ name: ownSkill.name, sourceDir });
      }
    }

    let stagedSkillsDir: StagedAntigravitySkillsDir | null = null;
    let stagedSkillsDisposePromise: Promise<void> | null = null;
    const releaseStagedSkillsDir = (): Promise<void> => {
      if (stagedSkillsDir) {
        const staged = stagedSkillsDir;
        stagedSkillsDir = null;
        stagedSkillsDisposePromise = staged.dispose();
      }
      return stagedSkillsDisposePromise ?? Promise.resolve();
    };

    const queue = createAsyncQueue<AgentEvent>();
    const translatorState = createAcpTranslatorState(opts.contextWindowBudget ?? 1_000_000);
    let resolver: InteractionResolver | null = null;
    let currentPermissionMode: PermissionMode = opts.permissionMode ?? 'default';
    let currentPlanMode = opts.planMode === true || currentPermissionMode === 'plan';
    let currentModel = opts.model ?? this.capabilities.availableModels[0]?.id ?? 'gemini-4-neon';
    let currentEffort: Effort | null = opts.effort ?? null;
    let availableModes: Array<{ id: string; name: string }> = [];
    let effortOptionId: string | null = null;
    let effortValueByEffort = new Map<Effort, string>();
    let modelOptionId: string | null = null;
    let acpSessionId = '';
    let resumedExistingSession = false;
    let turnRunning = false;
    let closed = false;
    let initResult: AcpInitializeResult | null = null;
    let currentExtraDirs = normalizeAdditionalDirectories(opts.extraDirs, cwd);
    let pendingExtraDirsSync = false;
    let supportedMcp: AcpMcpServer[] = [];
    const effectiveAdditionalDirs = (): string[] =>
      stagedSkillsDir
        ? normalizeAdditionalDirectories([...currentExtraDirs, stagedSkillsDir.dir], cwd)
        : currentExtraDirs;

    const handleServerRequest = async (req: AcpJsonRpcRequest): Promise<unknown> => {
      if (req.method !== 'session/request_permission') {
        throw new Error(`Unsupported ACP client method: ${req.method}`);
      }
      const params = req.params as unknown as AcpRequestPermissionParams;
      const options = Array.isArray(params?.options) ? params.options : [];
      const toolCall = params?.toolCall;

      // Full access mode bypasses interactive prompting
      if (currentPermissionMode === 'bypassPermissions') {
        return selectAcpPermissionOutcome(
          options,
          { kind: 'permission', behavior: 'allow' },
          true,
        );
      }

      if (!resolver) {
        // Without a resolver, allow if auto/acceptEdits, otherwise deny safely
        const behavior = currentPermissionMode === 'auto' ? 'allow' : 'deny';
        return selectAcpPermissionOutcome(
          options,
          { kind: 'permission', behavior },
          false,
        );
      }

      const requestId = `agy-perm-${randomUUID()}`;
      const toolName = normalizeToolName(toolCall ?? { title: 'tool', kind: 'tool' });
      const rawInput =
        toolCall?.rawInput && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput)
          ? (toolCall.rawInput as Record<string, unknown>)
          : {
              ...(toolCall?.rawInput !== undefined ? { raw: toolCall.rawInput } : {}),
              ...(toolCall?.locations?.[0]?.path ? { path: toolCall.locations[0].path } : {}),
            };
      const hasAlwaysAllow = options.some((o) => o.kind === 'allow_always');
      const interactionReq: InteractionRequest = {
        requestId,
        kind: 'permission',
        toolName,
        input: rawInput,
        title: toolCall?.title ?? toolName,
        displayName: toolCall?.title ?? toolName,
        description: toolCall?.kind ? `Antigravity (${toolCall.kind})` : undefined,
        ...(hasAlwaysAllow
          ? { suggestions: this.createSessionPermissionUpdates({ toolName }) }
          : {}),
      };

      const decision = await resolver(interactionReq);
      if (decision.kind !== 'permission') {
        return { outcome: { outcome: 'cancelled' } } satisfies AcpRequestPermissionResult;
      }
      const requestsSession = this.permissionDecisionRequestsSessionApproval(decision);
      return selectAcpPermissionOutcome(options, decision, requestsSession);
    };

    const handleNotification = (notification: AcpJsonRpcNotification) => {
      if (notification.method !== 'session/update') return;
      const params = notification.params as AcpSessionUpdateNotificationParams | undefined;
      if (!params || !params.update) return;
      if (acpSessionId && params.sessionId && params.sessionId !== acpSessionId) return;

      const update = params.update;
      if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
        applyConfigOptions(update.configOptions);
      }

      const events = translateAcpSessionUpdate(translatorState, update);
      for (const evt of events) {
        if (evt.type === 'plan_mode_changed') {
          currentPlanMode = (evt.data as { enabled?: boolean })?.enabled === true;
        }
        queue.push(evt);
      }
    };

    const applyConfigOptions = (configOptions: AcpSessionConfigOption[] | null | undefined) => {
      const extracted = extractAcpModelsFromSession({
        models: undefined,
        configOptions,
      });
      if (extracted.effortOptionId) {
        effortOptionId = extracted.effortOptionId;
        effortValueByEffort = extracted.effortValueByEffort;
      }
      if (extracted.modelOptionId) {
        modelOptionId = extracted.modelOptionId;
      }
    };

    const env = normalizeSpawnEnv(authEnv);
    const { client } = this.createClient(cwd, env, {
      onNotification: handleNotification,
      onServerRequest: handleServerRequest,
      onClose: () => {
        if (!closed) {
          closed = true;
          releaseMcpServers();
          void releaseStagedSkillsDir();
          if (turnRunning) {
            turnRunning = false;
            queue.push({
              type: 'error',
              source: this.kind,
              data: {
                message: 'Antigravity ACP process exited unexpectedly',
                isTerminal: true,
              },
            });
          }
          queue.end();
        }
      },
    });

    const cleanupOnStartupError = async (err: unknown): Promise<never> => {
      await client.close('startup-failed').catch(() => {});
      releaseMcpServers();
      await releaseStagedSkillsDir();
      queue.end();
      if (isAuthError(err)) {
        throw new AgentNotAuthenticatedError(
          this.kind,
          err instanceof Error ? err.message : 'Antigravity CLI is not authenticated. Run `agy` to sign in.',
        );
      }
      throw new AgentStartupStoppedError(err);
    };

    try {
      initResult = await this.handshakeInitialize(client);
      supportedMcp = mcpServers.filter((srv) => {
        if (srv.type === 'http') return initResult?.agentCapabilities?.mcpCapabilities?.http === true;
        if (srv.type === 'sse') return initResult?.agentCapabilities?.mcpCapabilities?.sse === true;
        return true;
      });
      const supportsAdditionalDirs = Boolean(
        initResult.agentCapabilities?.sessionCapabilities?.additionalDirectories,
      );
      if (supportsAdditionalDirs && skillsToStage.length > 0) {
        stagedSkillsDir = await stageAntigravitySkillsDir(skillsToStage, this.deps.logger);
      }
      const initialAdditionalDirs = effectiveAdditionalDirs();
      const extraDirsPayload =
        supportsAdditionalDirs && initialAdditionalDirs.length > 0
          ? { additionalDirectories: initialAdditionalDirs }
          : {};

      let sessionMeta: AcpSessionNewResult | AcpSessionLoadResult;
      if (opts.resumeSessionId) {
        const canResume = Boolean(initResult.agentCapabilities?.sessionCapabilities?.resume);
        const canLoad = initResult.agentCapabilities?.loadSession === true;
        if (canResume) {
          try {
            sessionMeta = await client.request<AcpSessionLoadResult>('session/resume', {
              sessionId: opts.resumeSessionId,
              cwd,
              mcpServers: supportedMcp,
              ...extraDirsPayload,
            });
            acpSessionId = opts.resumeSessionId;
            resumedExistingSession = true;
          } catch {
            // Fall back to session/load or fresh session
            if (canLoad) {
              sessionMeta = await client.request<AcpSessionLoadResult>('session/load', {
                sessionId: opts.resumeSessionId,
                cwd,
                mcpServers: supportedMcp,
                ...extraDirsPayload,
              });
              acpSessionId = opts.resumeSessionId;
              resumedExistingSession = true;
            } else {
              const created = await client.request<AcpSessionNewResult>('session/new', {
                cwd,
                mcpServers: supportedMcp,
                ...extraDirsPayload,
              });
              sessionMeta = created;
              acpSessionId = created.sessionId;
            }
          }
        } else if (canLoad) {
          sessionMeta = await client.request<AcpSessionLoadResult>('session/load', {
            sessionId: opts.resumeSessionId,
            cwd,
            mcpServers: supportedMcp,
            ...extraDirsPayload,
          });
          acpSessionId = opts.resumeSessionId;
          resumedExistingSession = true;
        } else {
          const created = await client.request<AcpSessionNewResult>('session/new', {
            cwd,
            mcpServers: supportedMcp,
            ...extraDirsPayload,
          });
          sessionMeta = created;
          acpSessionId = created.sessionId;
        }
      } else {
        const created = await client.request<AcpSessionNewResult>('session/new', {
          cwd,
          mcpServers: supportedMcp,
          ...extraDirsPayload,
        });
        sessionMeta = created;
        acpSessionId = created.sessionId;
      }

      if (!acpSessionId) {
        throw new Error('Antigravity ACP returned empty sessionId');
      }

      if (sessionMeta.modes?.availableModes) {
        availableModes = sessionMeta.modes.availableModes;
        translatorState.currentModeId = sessionMeta.modes.currentModeId;
      }
      const extracted = extractAcpModelsFromSession({
        models: sessionMeta.models,
        configOptions: sessionMeta.configOptions,
      });
      effortOptionId = extracted.effortOptionId;
      effortValueByEffort = extracted.effortValueByEffort;
      modelOptionId = extracted.modelOptionId;
      if (extracted.models.length > 0) {
        this.updateAvailableModels({
          models: extracted.models,
          currentModelId: extracted.currentModelId,
          agentInfo: initResult.agentInfo,
          authMethods: initResult.authMethods,
          tier: extractAntigravityTier(sessionMeta._meta),
        });
      }
      if (!opts.model && extracted.currentModelId) {
        currentModel = extracted.currentModelId;
      }

      // Apply requested model / effort / mode on fresh or resumed session
      if (opts.model && opts.model !== extracted.currentModelId) {
        await applyModel(opts.model).catch((err) => {
          this.deps.logger.warn('antigravity initial model selection ignored by server', {
            model: opts.model,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      if (opts.effort) {
        await applyEffort(opts.effort).catch((err) => {
          this.deps.logger.warn('antigravity initial effort selection ignored by server', {
            effort: opts.effort,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
      const initialModeId = mapPermissionModeToAcpMode(currentPermissionMode, currentPlanMode, availableModes);
      if (initialModeId && initialModeId !== translatorState.currentModeId) {
        await client
          .request('session/set_mode', { sessionId: acpSessionId, modeId: initialModeId })
          .then(() => {
            translatorState.currentModeId = initialModeId;
          })
          .catch((err) => {
            this.deps.logger.warn('antigravity initial mode selection ignored by server', {
              modeId: initialModeId,
              error: err instanceof Error ? err.message : String(err),
            });
          });
      }

      queue.push({
        type: 'session_id',
        source: this.kind,
        data: acpSessionId,
      });
    } catch (err) {
      return cleanupOnStartupError(err);
    }

    async function applyModel(modelId: string): Promise<void> {
      if (modelOptionId) {
        await client.request('session/set_config_option', {
          sessionId: acpSessionId,
          configId: modelOptionId,
          value: modelId,
        });
      } else {
        await client.request('session/set_model', {
          sessionId: acpSessionId,
          modelId,
        });
      }
      currentModel = modelId;
    }

    async function applyEffort(effort: Effort): Promise<void> {
      if (!effortOptionId) {
        currentEffort = effort;
        return;
      }
      const wireValue = effortValueByEffort.get(effort) ?? effort;
      await client.request('session/set_config_option', {
        sessionId: acpSessionId,
        configId: effortOptionId,
        value: wireValue,
      });
      currentEffort = effort;
    }

    const imageSupported = initResult?.agentCapabilities?.promptCapabilities?.image !== false;
    const systemPromptPrefix = [this.deps.runtimeConfig.systemPrompt, opts.userPrompt]
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      .join('\n\n');
    let sentSystemPrompt = resumedExistingSession;

    const syncAdditionalDirectories = async (): Promise<void> => {
      if (closed || !acpSessionId) return;
      const canAdditionalDirs = Boolean(
        initResult?.agentCapabilities?.sessionCapabilities?.additionalDirectories,
      );
      const canResume = Boolean(initResult?.agentCapabilities?.sessionCapabilities?.resume);
      if (!canAdditionalDirs || !canResume) return;
      await client
        .request<AcpSessionLoadResult>('session/resume', {
          sessionId: acpSessionId,
          cwd,
          mcpServers: supportedMcp,
          additionalDirectories: effectiveAdditionalDirs(),
        })
        .catch((err) => {
          this.deps.logger.warn('antigravity session/resume for extraDirs update failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    };

    const runPrompt = async (message: UserMessage, isSteer: boolean): Promise<void> => {
      if (closed) throw new Error('Antigravity session is closed');
      if (!isSteer && pendingExtraDirsSync) {
        pendingExtraDirsSync = false;
        await syncAdditionalDirectories();
      }
      const blocks = await userMessageToAcpBlocks(message, imageSupported);
      if (!sentSystemPrompt && systemPromptPrefix) {
        sentSystemPrompt = true;
        blocks.unshift({
          type: 'text',
          text: `<host_context>\n${systemPromptPrefix}\n</host_context>`,
        });
      }

      if (!isSteer) {
        resetTranslatorTurn(translatorState);
        turnRunning = true;
        queue.push({
          type: 'status',
          source: this.kind,
          data: {
            status: 'Thinking…',
            isRunning: true,
            ...snapshotTranslatorUsage(translatorState),
          },
        });
      }

      const promptSessionId = acpSessionId;
      // Fire `session/prompt` asynchronously so `send()` resolves once accepted,
      // while streaming updates and final `done` flow through `events()`.
      void client
        .request<AcpSessionPromptResult>(
          'session/prompt',
          {
            sessionId: promptSessionId,
            prompt: blocks,
          },
          { noTimeout: true },
        )
        .then((result) => {
          if (isSteer) return;
          turnRunning = false;
          for (const evt of translateAcpTurnCompleted(translatorState, result, promptSessionId)) {
            queue.push(evt);
          }
        })
        .catch((err: unknown) => {
          if (isSteer) return;
          turnRunning = false;
          if (closed) return;
          const messageText = err instanceof Error ? err.message : String(err);
          queue.push({
            type: 'error',
            source: this.kind,
            data: {
              message: messageText,
              isTerminal: true,
              ...(isAuthError(err) ? { reason: 'auth_required' } : {}),
            },
          });
        });
    };

    const agentKind = this.kind;
    const logger = this.deps.logger;
    const handle: AgentSessionHandle = {
      get id() {
        return acpSessionId;
      },
      agentKind: this.kind,
      disabledSkillPaths: disabledSkillLaunch.identities,
      get model() {
        return currentModel;
      },
      async send(message: UserMessage, _sendOpts?: SendOptions) {
        await runPrompt(message, false);
      },
      async steer(message: UserMessage, _sendOpts?: SendOptions) {
        await runPrompt(message, true);
      },
      async abort() {
        if (closed) return;
        await client.notify('session/cancel', { sessionId: acpSessionId });
      },
      async close(_teardown?: AgentSessionTeardownOptions) {
        if (closed) return;
        closed = true;
        turnRunning = false;
        try {
          if (acpSessionId && initResult?.agentCapabilities?.sessionCapabilities?.close) {
            await client.request('session/close', { sessionId: acpSessionId }, { timeoutMs: 2_000 }).catch(() => {});
          }
          await client.close('session-closed');
        } finally {
          releaseMcpServers();
          await releaseStagedSkillsDir();
          queue.end();
        }
      },
      events() {
        return queue;
      },
      getUsageSnapshot(): UsageSnapshot {
        return snapshotTranslatorUsage(translatorState);
      },
      setInteractionResolver(next: InteractionResolver) {
        resolver = next;
      },
      async setModel(model: string, modelOpts?: { effort?: Effort }) {
        await applyModel(model);
        if (modelOpts?.effort) {
          await applyEffort(modelOpts.effort).catch(() => {});
        }
      },
      async setEffort(effort: Effort) {
        await applyEffort(effort);
      },
      async setPermissionMode(mode: PermissionMode) {
        currentPermissionMode = mode;
        if (mode === 'plan') currentPlanMode = true;
        else if (currentPlanMode && mode !== 'default') currentPlanMode = false;
        const modeId = mapPermissionModeToAcpMode(currentPermissionMode, currentPlanMode, availableModes);
        if (modeId && modeId !== translatorState.currentModeId) {
          await client
            .request('session/set_mode', { sessionId: acpSessionId, modeId })
            .then(() => {
              translatorState.currentModeId = modeId;
            })
            .catch(() => {});
        }
      },
      async setPlanMode(enabled: boolean) {
        currentPlanMode = enabled;
        const modeId = mapPermissionModeToAcpMode(currentPermissionMode, currentPlanMode, availableModes);
        if (modeId && modeId !== translatorState.currentModeId) {
          await client
            .request('session/set_mode', { sessionId: acpSessionId, modeId })
            .then(() => {
              translatorState.currentModeId = modeId;
            })
            .catch(() => {});
        }
      },
      async setExtraDirs(dirs: string[], _libraryRoot?: string | null) {
        currentExtraDirs = normalizeAdditionalDirectories(dirs, cwd);
        if (turnRunning) {
          pendingExtraDirsSync = true;
          return;
        }
        pendingExtraDirsSync = false;
        await syncAdditionalDirectories();
      },
      getPlanMode() {
        return currentPlanMode;
      },
      getEffort() {
        return currentEffort;
      },
      async setVendorOptions(patch: Record<string, unknown>) {
        Object.assign(mutableVendorOptions, patch);
      },
      isTurnRunning() {
        return turnRunning;
      },
      async previewRewindFiles(): Promise<RewindFilesResult> {
        // 文件变化由 Desktop 的 Git shadow savepoint 预览；Antigravity 原生层只负责对话回退。
        return {
          canRewind: true,
          filesChanged: [],
          insertions: 0,
          deletions: 0,
        };
      },
      async commitRewindFiles(
        _userUuid: string,
        priorAssistantUuid: string,
        rewindOpts?: RewindCommitOptions,
      ): Promise<RewindCommitResult> {
        if (closed) {
          throw new Error('Antigravity session is closed');
        }
        if (turnRunning) {
          const err = new Error('SESSION_RUNNING: 会话进行中，无法 rewind');
          (err as { code?: string }).code = 'SESSION_RUNNING';
          throw err;
        }
        const anchorMessageId = (rewindOpts?.lastTurnId ?? priorAssistantUuid)?.trim() || undefined;
        const supportsAdditionalDirs = Boolean(
          initResult?.agentCapabilities?.sessionCapabilities?.additionalDirectories,
        );
        const dirs = effectiveAdditionalDirs();
        const extraDirsPayload =
          supportsAdditionalDirs && dirs.length > 0 ? { additionalDirectories: dirs } : {};
        const previousSessionId = acpSessionId;

        let replacement: AcpSessionNewResult;
        let isFreshSession = false;

        if (rewindOpts?.rewindsToNativeThreadStart === true && !anchorMessageId) {
          // 目标是当前原生会话的第一轮且前面没有需要保留的历史：原地新开空会话，零进程重启。
          replacement = await client.request<AcpSessionNewResult>('session/new', {
            cwd,
            mcpServers: supportedMcp,
            ...extraDirsPayload,
          });
          isFreshSession = true;
        } else if (anchorMessageId) {
          if (!initResult?.agentCapabilities?.sessionCapabilities?.fork) {
            throw new NotSupportedError('fork', {
              supported: false,
              reason: 'sdk-missing',
              message: 'Installed Antigravity CLI does not support session/fork',
            });
          }
          replacement = await client.request<AcpSessionForkResult>('session/fork', {
            sessionId: previousSessionId,
            cwd,
            mcpServers: supportedMcp,
            ...extraDirsPayload,
            _meta: buildAntigravityForkMeta(anchorMessageId),
          });
        } else {
          const err = new Error(
            'Antigravity rewind requires either a native message anchor or native thread start',
          );
          (err as { code?: string }).code = 'ANTIGRAVITY_REWIND_ANCHOR_MISSING';
          throw err;
        }

        if (!replacement?.sessionId) {
          throw new Error('Antigravity ACP rewind returned empty sessionId');
        }

        const nextSessionId = replacement.sessionId;
        if (closed) {
          if (initResult?.agentCapabilities?.sessionCapabilities?.close) {
            await client
              .request('session/close', { sessionId: nextSessionId }, { timeoutMs: 2_000 })
              .catch(() => {});
          }
          throw new Error('Antigravity session closed during rewind');
        }

        acpSessionId = nextSessionId;
        pendingExtraDirsSync = false;
        sentSystemPrompt = !isFreshSession;
        resetTranslatorUsage(translatorState);

        if (replacement.modes?.availableModes) {
          availableModes = replacement.modes.availableModes;
          translatorState.currentModeId = replacement.modes.currentModeId;
        }
        const extracted = extractAcpModelsFromSession({
          models: replacement.models,
          configOptions: replacement.configOptions,
        });
        if (extracted.effortOptionId) {
          effortOptionId = extracted.effortOptionId;
          effortValueByEffort = extracted.effortValueByEffort;
        }
        if (extracted.modelOptionId) {
          modelOptionId = extracted.modelOptionId;
        }

        if (currentModel && currentModel !== extracted.currentModelId) {
          await applyModel(currentModel).catch((err) => {
            logger.warn('antigravity rewind model sync ignored by server', {
              model: currentModel,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
        if (currentEffort) {
          await applyEffort(currentEffort).catch((err) => {
            logger.warn('antigravity rewind effort sync ignored by server', {
              effort: currentEffort,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
        const targetModeId = mapPermissionModeToAcpMode(
          currentPermissionMode,
          currentPlanMode,
          availableModes,
        );
        if (targetModeId && targetModeId !== translatorState.currentModeId) {
          await client
            .request('session/set_mode', { sessionId: acpSessionId, modeId: targetModeId })
            .then(() => {
              translatorState.currentModeId = targetModeId;
            })
            .catch((err) => {
              logger.warn('antigravity rewind mode sync ignored by server', {
                modeId: targetModeId,
                error: err instanceof Error ? err.message : String(err),
              });
            });
        }

        if (
          previousSessionId &&
          previousSessionId !== acpSessionId &&
          initResult?.agentCapabilities?.sessionCapabilities?.close
        ) {
          await client
            .request('session/close', { sessionId: previousSessionId }, { timeoutMs: 2_000 })
            .catch(() => {});
        }

        queue.push({
          type: 'session_id',
          source: agentKind,
          data: acpSessionId,
        });
        return { sdkSessionId: acpSessionId };
      },
    };

    return handle;
  }
}

export type {
  AcpTransport,
  AcpStdioTransportOptions,
  AcpTransportCloseInfo,
} from './acp-client.js';
export type {
  AcpAntigravityTierMeta,
  AcpAntigravitySessionMeta,
  AcpMcpServer,
  AcpInitializeResult,
  AcpSessionForkParams,
  AcpSessionForkResult,
  AcpSessionNewResult,
  AcpSessionUpdate,
  AcpRequestPermissionParams,
  AcpRequestPermissionResult,
} from './acp-types.js';
export { AcpClient, AcpRpcError, createAcpStdioTransport } from './acp-client.js';
