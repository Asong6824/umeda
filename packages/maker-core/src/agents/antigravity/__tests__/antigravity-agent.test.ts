/**
 * 测试价值
 * - 生产入口与可观察结果：通过 AntigravityAgent.startSession / refreshLocalModels / oneShot 与
 *   SessionHandle 公共方法，验证 ACP JSON-RPC 握手、流式思考/正文、工具调用与结果、权限审批双向回调、
 *   取消、会话恢复、模型/模式/思考档位切换及启动失败清理契约。
 * - Bug／规则依据：docs/dev-rules/maker-core-and-agent-behavior.md 启动失败清理契约与事件流统一契约。
 * - 现有覆盖缺口：新增独立 Agent 引擎 'antigravity'，此前无任何 ACP 适配器测试。
 * - 最小失败输入：进程内内存 fake ACP transport 驱动各协议分支（正常回合、allow/session-allow/deny 权限、
 *   auth 拒绝启动、cancel 终止）。
 * - tier：unit（零真实子进程与磁盘等待，进程内内存 transport）。
 */

import { describe, expect, it, vi } from 'vitest';

import {
  AgentNotAuthenticatedError,
  AgentStartupStoppedError,
  NotSupportedError,
  type AgentDeps,
  type AgentEvent,
  type AuthAdapter,
  type InteractionDecision,
  type InteractionRequest,
  type Logger,
} from '../../../index.js';
import {
  AntigravityAgent,
  type AcpTransport,
  type AcpTransportCloseInfo,
} from '../index.js';

function createNoopLogger(): Logger {
  const logger: Logger = {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    fatal: () => {},
    child: () => logger,
  };
  return logger;
}

function createAuthAdapter(env: Record<string, string> = {}): AuthAdapter {
  return {
    getState: async () => ({ authenticated: true, authSource: 'oauth' }),
    getAuthEnv: async () => env,
    triggerLogin: async () => ({ authenticated: true }),
    logout: async () => {},
  };
}

interface FakeAcpServerHandlers {
  onRequest: (
    method: string,
    params: Record<string, unknown> | undefined,
    helpers: {
      sendNotification: (method: string, params: Record<string, unknown>) => void;
      sendServerRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
    },
  ) => Promise<unknown>;
  onNotification?: (method: string, params: Record<string, unknown> | undefined) => void;
}

function createFakeAcpTransport(handlers: FakeAcpServerHandlers): {
  transport: AcpTransport;
  sentRequests: Array<{ method: string; params: unknown }>;
  sentNotifications: Array<{ method: string; params: unknown }>;
  closedCount: () => number;
} {
  const lineListeners = new Set<(line: string) => void>();
  const closeListeners = new Set<(info: AcpTransportCloseInfo) => void>();
  const serverPending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const sentRequests: Array<{ method: string; params: unknown }> = [];
  const sentNotifications: Array<{ method: string; params: unknown }> = [];
  let serverNextId = 1000;
  let closed = false;
  let closes = 0;

  const emitLine = (obj: unknown) => {
    const raw = JSON.stringify(obj);
    for (const fn of [...lineListeners]) fn(raw);
  };

  const sendNotification = (method: string, params: Record<string, unknown>) => {
    emitLine({ jsonrpc: '2.0', method, params });
  };

  const sendServerRequest = (method: string, params: Record<string, unknown>) => {
    const id = serverNextId++;
    return new Promise<unknown>((resolve, reject) => {
      serverPending.set(id, { resolve, reject });
      emitLine({ jsonrpc: '2.0', id, method, params });
    });
  };

  const transport: AcpTransport = {
    pid: 4242,
    isClosed: () => closed,
    onLine(fn) {
      lineListeners.add(fn);
      return () => { lineListeners.delete(fn); };
    },
    onClose(fn) {
      closeListeners.add(fn);
      return () => { closeListeners.delete(fn); };
    },
    async close(reason = 'closed') {
      if (closed) return;
      closed = true;
      closes++;
      for (const fn of [...closeListeners]) fn({ code: 0, signal: null, reason });
    },
    async writeLine(line: string) {
      if (closed) throw new Error('transport closed');
      const msg = JSON.parse(line) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { code: number; message: string };
      };
      // Client response to a server-initiated request
      if (typeof msg.id === 'number' && !msg.method) {
        const entry = serverPending.get(msg.id);
        if (entry) {
          serverPending.delete(msg.id);
          if (msg.error) entry.reject(new Error(msg.error.message));
          else entry.resolve(msg.result);
        }
        return;
      }
      // Client notification
      if (msg.method && msg.id === undefined) {
        sentNotifications.push({ method: msg.method, params: msg.params });
        handlers.onNotification?.(msg.method, msg.params);
        return;
      }
      // Client request
      if (msg.method && msg.id !== undefined) {
        sentRequests.push({ method: msg.method, params: msg.params });
        queueMicrotask(async () => {
          try {
            const result = await handlers.onRequest(msg.method!, msg.params, {
              sendNotification,
              sendServerRequest,
            });
            if (!closed) {
              emitLine({ jsonrpc: '2.0', id: msg.id, result });
            }
          } catch (err) {
            if (!closed) {
              emitLine({
                jsonrpc: '2.0',
                id: msg.id,
                error: {
                  code: -32000,
                  message: err instanceof Error ? err.message : String(err),
                },
              });
            }
          }
        });
      }
    },
  };

  return { transport, sentRequests, sentNotifications, closedCount: () => closes };
}

function createDeps(): AgentDeps {
  return {
    binaryPath: '/usr/local/bin/agy',
    auth: createAuthAdapter(),
    runtimeConfig: {},
    logger: createNoopLogger(),
  };
}

async function collectUntilDone(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const evt of events) {
    out.push(evt);
    if (evt.type === 'done' || (evt.type === 'error' && (evt.data as { isTerminal?: boolean })?.isTerminal !== false)) {
      break;
    }
  }
  return out;
}

describe('AntigravityAgent (ACP)', () => {
  it('streams thinking, tool calls, permission approval, text, usage, and done over ACP', async () => {
    let permissionOutcome: unknown = null;
    const fake = createFakeAcpTransport({
      async onRequest(method, params, { sendNotification, sendServerRequest }) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true },
              mcpCapabilities: { http: true },
              sessionCapabilities: { resume: {} },
            },
            agentInfo: { name: 'antigravity', version: '1.5.32' },
          };
        }
        if (method === 'session/new') {
          return {
            sessionId: 'agy-sess-1',
            modes: {
              currentModeId: 'default',
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'accept-edits', name: 'Accept Edits' },
                { id: 'plan', name: 'Plan' },
              ],
            },
            models: {
              currentModelId: 'gemini-4-neon',
              availableModels: [
                { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                { modelId: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
              ],
            },
            configOptions: [
              {
                id: 'thought_level',
                name: 'Thinking Level',
                category: 'thought_level',
                type: 'select',
                currentValue: 'high',
                options: [
                  { value: 'low', name: 'Low' },
                  { value: 'high', name: 'High' },
                  { value: 'extra', name: 'Extra' },
                ],
              },
            ],
          };
        }
        if (method === 'session/prompt') {
          const sessionId = String(params?.sessionId);
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: 'Planning file edit' },
            },
          });
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-1',
              title: 'edit_file',
              kind: 'edit',
              status: 'pending',
              rawInput: { path: 'src/app.ts' },
            },
          });
          permissionOutcome = await sendServerRequest('session/request_permission', {
            sessionId,
            toolCall: {
              toolCallId: 'tc-1',
              title: 'edit_file',
              kind: 'edit',
              rawInput: { path: 'src/app.ts' },
            },
            options: [
              { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
              { optionId: 'allow-all', name: 'Always allow', kind: 'allow_always' },
              { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
            ],
          });
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc-1',
              status: 'completed',
              content: [{ type: 'content', content: { type: 'text', text: 'Updated src/app.ts' } }],
            },
          });
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'All ' },
            },
          });
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'done.' },
            },
          });
          return {
            stopReason: 'end_turn',
            usage: { inputTokens: 120, outputTokens: 35, totalTokens: 155 },
          };
        }
        if (method === 'session/set_model' || method === 'session/set_config_option' || method === 'session/set_mode') {
          return {};
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const discovered: string[][] = [];
    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
      onModelsDiscovered: (cat) => discovered.push(cat.models.map((m) => m.id)),
    });

    const handle = await agent.startSession({
      workingDir: '/tmp/project',
      model: 'gemini-4-neon',
      permissionMode: 'default',
    });

    const seenRequests: InteractionRequest[] = [];
    handle.setInteractionResolver(async (req): Promise<InteractionDecision> => {
      seenRequests.push(req);
      return {
        kind: 'permission',
        behavior: 'allow',
        permissionUpdates: [{ type: 'addRules', destination: 'session', behavior: 'allow', rules: [] }],
      };
    });

    expect(handle.id).toBe('agy-sess-1');
    expect(discovered).toEqual([['gemini-4-neon', 'gemini-4-hydrogen']]);

    await handle.send({ type: 'user', content: 'Update app.ts' });
    const events = await collectUntilDone(handle.events());

    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0]?.kind).toBe('permission');
    expect(permissionOutcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-all' } });

    expect(events.some((e) => e.type === 'session_id' && e.data === 'agy-sess-1')).toBe(true);
    expect(events.some((e) => e.type === 'thinking' && (e.data as { text?: string }).text === 'Planning file edit')).toBe(true);
    expect(events.some((e) => e.type === 'tool_use' && (e.data as { toolName?: string }).toolName === 'edit_file')).toBe(true);
    expect(events.some((e) => e.type === 'tool_result_full' && (e.data as { fullText?: string }).fullText === 'Updated src/app.ts')).toBe(true);
    expect(events.some((e) => e.type === 'text' && (e.data as { isFinal?: boolean; text?: string }).isFinal === true && (e.data as { text?: string }).text === 'All done.')).toBe(true);

    const done = events.find((e) => e.type === 'done');
    expect((done?.data as { status?: string; result?: string })?.status).toBe('completed');
    expect((done?.data as { result?: string })?.result).toBe('All done.');
    expect(handle.getUsageSnapshot().tokenUsage).toBe(155);

    await handle.setModel!('gemini-4-hydrogen', { effort: 'xhigh' });
    await handle.setPlanMode!(true);
    await handle.abort();
    expect(fake.sentRequests.some((r) => r.method === 'session/set_model')).toBe(true);
    expect(fake.sentRequests.some((r) => r.method === 'session/set_config_option' && (r.params as { value?: string })?.value === 'extra')).toBe(true);
    expect(fake.sentRequests.some((r) => r.method === 'session/set_mode' && (r.params as { modeId?: string })?.modeId === 'plan')).toBe(true);
    expect(fake.sentNotifications.some((n) => n.method === 'session/cancel')).toBe(true);

    await handle.close();
    expect(fake.closedCount()).toBe(1);
  });

  it('maps unauthenticated startup errors to AgentNotAuthenticatedError and cleans up transport', async () => {
    const fake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') return { protocolVersion: 1 };
        throw new Error('Authentication required: please sign in with agy');
      },
    });
    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });

    await expect(agent.startSession({ workingDir: '/tmp/project', model: 'gemini-4-neon' })).rejects.toBeInstanceOf(
      AgentNotAuthenticatedError,
    );
    expect(fake.closedCount()).toBe(1);
  });

  it('wraps generic startup failures in AgentStartupStoppedError after closing transport', async () => {
    const fake = createFakeAcpTransport({
      async onRequest() {
        throw new Error('ACP handshake failure');
      },
    });
    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });

    await expect(agent.startSession({ workingDir: '/tmp/project', model: 'gemini-4-neon' })).rejects.toBeInstanceOf(
      AgentStartupStoppedError,
    );
    expect(fake.closedCount()).toBe(1);
  });

  it('resumes an existing session via session/resume and supports bypassPermissions auto-approval', async () => {
    let seenOutcome: unknown = null;
    const fake = createFakeAcpTransport({
      async onRequest(method, params, { sendServerRequest }) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {} } },
          };
        }
        if (method === 'session/resume') {
          expect(params?.sessionId).toBe('prev-sess-42');
          return { modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }] } };
        }
        if (method === 'session/prompt') {
          seenOutcome = await sendServerRequest('session/request_permission', {
            sessionId: 'prev-sess-42',
            toolCall: { toolCallId: 'tc-2', title: 'bash', kind: 'execute' },
            options: [
              { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
              { optionId: 'allow-always', name: 'Always', kind: 'allow_always' },
            ],
          });
          return { stopReason: 'end_turn' };
        }
        return {};
      },
    });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });

    const handle = await agent.startSession({
      workingDir: '/tmp/project',
      model: 'gemini-4-neon',
      resumeSessionId: 'prev-sess-42',
      permissionMode: 'bypassPermissions',
    });
    expect(handle.id).toBe('prev-sess-42');

    await handle.send({ type: 'user', content: 'Run tests' });
    await collectUntilDone(handle.events());
    expect(seenOutcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-always' } });
    await handle.close();
  });

  it('derives decoupled models and exact per-model efforts from real agy acp configOptions', async () => {
    const fake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') return { protocolVersion: 1 };
        if (method === 'session/new') {
          return {
            sessionId: 'probe-1',
            models: {
              currentModelId: 'gemini-4-neon-high',
              availableModels: [
                { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
                { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
                { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
                { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
                { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
                { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
              ],
            },
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'gemini-4-neon',
                options: [
                  { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                  { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                  { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
                  { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
                ],
              },
              {
                id: 'thought_level',
                name: 'Thinking Level',
                category: 'thought_level',
                type: 'select',
                currentValue: 'high',
                options: [
                  { value: 'low', name: 'Low' },
                  { value: 'high', name: 'High' },
                  { value: 'xhigh', name: 'Extra' },
                ],
              },
            ],
          };
        }
        return {};
      },
    });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });
    const ok = await agent.refreshLocalModels();
    expect(ok).toBe(true);
    const byId = new Map(agent.capabilities.availableModels.map((m) => [m.id, m]));
    expect(byId.get('gemini-4-neon')?.efforts).toEqual(['low', 'high', 'xhigh']);
    expect(byId.get('gemini-4-carbon')?.efforts).toEqual(['low', 'high']);
    expect(byId.get('gemini-pro-orchestrator-neon')?.efforts).toEqual([]);
    expect(byId.get('gemini-pro-orchestrator-neon')?.defaultEffort).toBeNull();
    expect(byId.get('claude-opus-5-5')?.group).toBe('anthropic');
  });

  it('forwards extraDirs as additionalDirectories on session/new and hot-updates via setExtraDirs', async () => {
    const fake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: {
                resume: {},
                close: {},
                additionalDirectories: {},
              },
            },
          };
        }
        if (method === 'session/new') {
          return {
            sessionId: 'agy-dirs-1',
            models: {
              currentModelId: 'gemini-4-neon',
              availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
            },
          };
        }
        if (method === 'session/resume' || method === 'session/close') {
          return {};
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });
    expect(agent.capabilities.extraDirs.supported).toBe(true);

    const handle = await agent.startSession({
      workingDir: '/tmp/work',
      model: 'gemini-4-neon',
      extraDirs: ['/tmp/work', '/tmp/ref-a', '/tmp/ref-a', '/tmp/ref-b'],
    });
    const newReq = fake.sentRequests.find((r) => r.method === 'session/new');
    expect((newReq?.params as { additionalDirectories?: string[] })?.additionalDirectories).toEqual([
      '/tmp/ref-a',
      '/tmp/ref-b',
    ]);

    await handle.setExtraDirs?.(['/tmp/ref-c']);
    const resumeReq = fake.sentRequests.find((r) => r.method === 'session/resume');
    expect(resumeReq?.params).toMatchObject({
      sessionId: 'agy-dirs-1',
      additionalDirectories: ['/tmp/ref-c'],
    });
    await handle.close();
  });

  it('forks native sessions via ACP session/fork and rejects remoteHostId', async () => {
    const fake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { fork: {}, close: {} },
            },
          };
        }
        if (method === 'session/fork') {
          return { sessionId: 'agy-forked-2' };
        }
        if (method === 'session/close') {
          return {};
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });
    expect(agent.capabilities.fork.supported).toBe(true);

    await expect(
      agent.forkSdkSession({
        sourceSdkSessionId: 'agy-src-1',
        upToMessageId: undefined,
        remoteHostId: 'ssh-box',
      }),
    ).rejects.toBeInstanceOf(NotSupportedError);

    const result = await agent.forkSdkSession({
      sourceSdkSessionId: 'agy-src-1',
      upToMessageId: undefined,
      workingDir: '/tmp/work',
    });
    expect(result.newSdkSessionId).toBe('agy-forked-2');
    expect(result.usedNativeForkAnchor).toBe(true);
    expect(fake.sentRequests.find((r) => r.method === 'session/fork')?.params).toMatchObject({
      sessionId: 'agy-src-1',
      cwd: '/tmp/work',
    });
    expect(fake.closedCount()).toBe(1);
  });

  it('captures _meta.antigravity.tier on refreshLocalModels and calls auth/logout in logoutViaAcp', async () => {
    let observedTier: { name?: string; id?: string; upgradeUri?: string } | undefined;
    const allSentRequests: Array<{ method: string; params: unknown }> = [];
    const makeFake = () =>
      createFakeAcpTransport({
        async onRequest(method, params) {
          allSentRequests.push({ method, params });
          if (method === 'initialize') {
            return {
              protocolVersion: 1,
              agentCapabilities: {
                sessionCapabilities: { close: {} },
                auth: { logout: {} },
              },
            };
          }
          if (method === 'session/new') {
            return {
              sessionId: 'probe-tier-1',
              models: {
                currentModelId: 'gemini-4-neon',
                availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
              },
              _meta: {
                antigravity: {
                  tier: {
                    name: 'Google AI Ultra',
                    id: 'g1-ultra-lite-tier',
                    upgradeUri: 'https://antigravity.google/g1-upgrade',
                  },
                },
              },
            };
          }
          if (method === 'session/close' || method === 'auth/logout') {
            return {};
          }
          throw new Error(`Unexpected method ${method}`);
        },
      });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => makeFake().transport,
      onModelsDiscovered: (cat) => {
        observedTier = cat.tier;
      },
    });
    expect(await agent.refreshLocalModels()).toBe(true);
    expect(observedTier?.name).toBe('Google AI Ultra');
    expect(await agent.logoutViaAcp()).toBe(true);
    expect(allSentRequests.some((r) => r.method === 'auth/logout')).toBe(true);
  });

  // 测试价值：验证 AntigravityAgent.startSession 透传 sessionInstanceId/vendorOptions/memoryScopeKey
  // 并在正常关闭与启动失败时各精确释放一次 MCP 桥接上下文，避免旧实例绕过校验与 bridge 泄漏。
  it('forwards session instance context to resolveMcpServers and disposes it once on close or startup failure', async () => {
    const seenContexts: Array<{
      sessionId?: string;
      sessionInstanceId?: string;
      workingDir: string;
      vendorOptions?: Record<string, unknown>;
      memoryScopeKey?: string;
    }> = [];
    const disposeOk = vi.fn();
    const okFake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              mcpCapabilities: { http: true },
              sessionCapabilities: { close: {} },
            },
          };
        }
        if (method === 'session/new') {
          return { sessionId: 'agy-mcp-1' };
        }
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const okAgent = new AntigravityAgent(createDeps(), {
      createTransport: () => okFake.transport,
      resolveMcpServers: (ctx) => {
        seenContexts.push(ctx);
        return {
          servers: [{ type: 'http', name: 'umeda_helper', url: 'http://127.0.0.1:9999/mcp/umeda_helper' }],
          dispose: disposeOk,
        };
      },
    });

    const handle = await okAgent.startSession({
      sessionId: 'biz-sess-1',
      sessionInstanceId: 'inst-1',
      workingDir: '/tmp/project',
      model: 'gemini-4-neon',
      makerMemoryScopeKey: 'scope-1',
      vendorOptions: { initialFlag: true },
    });
    expect(seenContexts).toHaveLength(1);
    expect(seenContexts[0]).toMatchObject({
      sessionId: 'biz-sess-1',
      sessionInstanceId: 'inst-1',
      workingDir: '/tmp/project',
      memoryScopeKey: 'scope-1',
      vendorOptions: { initialFlag: true },
    });
    await handle.setVendorOptions?.({ orcaRole: 'lead' });
    expect(seenContexts[0]?.vendorOptions).toMatchObject({ initialFlag: true, orcaRole: 'lead' });

    await handle.close();
    await handle.close();
    expect(disposeOk).toHaveBeenCalledTimes(1);

    const disposeFailed = vi.fn();
    const failFake = createFakeAcpTransport({
      async onRequest() {
        throw new Error('ACP handshake failed');
      },
    });
    const failAgent = new AntigravityAgent(createDeps(), {
      createTransport: () => failFake.transport,
      resolveMcpServers: () => ({
        servers: [{ type: 'http', name: 'umeda_helper', url: 'http://127.0.0.1:9999/mcp/umeda_helper' }],
        dispose: disposeFailed,
      }),
    });

    await expect(
      failAgent.startSession({
        sessionId: 'biz-sess-2',
        sessionInstanceId: 'inst-2',
        workingDir: '/tmp/project',
        model: 'gemini-4-neon',
      }),
    ).rejects.toBeInstanceOf(AgentStartupStoppedError);
    expect(disposeFailed).toHaveBeenCalledTimes(1);
  });

  // 测试价值：验证 `usage_update._meta.antigravity.turnUsage` 与 `session/prompt` `result.usage`
  // 同为 per-turn 语义时不双倍计数，且终态 status 为 `Done`、done.data.usage 携带完整分项供宿主记账。
  it('translates per-turn _meta.antigravity.turnUsage without double counting and emits Done status', async () => {
    let promptCount = 0;
    const fake = createFakeAcpTransport({
      async onRequest(method, params, { sendNotification }) {
        if (method === 'initialize') {
          return { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } };
        }
        if (method === 'session/new') {
          return { sessionId: 'agy-usage-1' };
        }
        if (method === 'session/prompt') {
          promptCount += 1;
          const sessionId = String(params?.sessionId);
          const turnUsage =
            promptCount === 1
              ? {
                  inputTokens: 18155,
                  outputTokens: 23,
                  cachedReadTokens: 0,
                  cachedWriteTokens: 0,
                  thoughtTokens: 21,
                  totalTokens: 18178,
                }
              : {
                  inputTokens: 2289,
                  outputTokens: 17,
                  cachedReadTokens: 15963,
                  cachedWriteTokens: 0,
                  thoughtTokens: 15,
                  totalTokens: 18269,
                };
          const used = promptCount === 1 ? 18155 : 18252;
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'usage_update',
              used,
              size: 1_000_000,
              _meta: { antigravity: { turnUsage } },
            },
          });
          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: `Reply ${promptCount}` },
            },
          });
          return { stopReason: 'end_turn', usage: turnUsage };
        }
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const agent = new AntigravityAgent(createDeps(), {
      createTransport: () => fake.transport,
    });
    const handle = await agent.startSession({ workingDir: '/tmp/project', model: 'gemini-4-neon' });

    await handle.send({ type: 'user', content: 'Turn 1' });
    const turn1 = await collectUntilDone(handle.events());
    const status1 = turn1.filter((e) => e.type === 'status').at(-1)?.data as Record<string, unknown>;
    const done1 = turn1.find((e) => e.type === 'done')?.data as { usage?: Record<string, unknown> };
    expect(status1).toMatchObject({
      status: 'Done',
      isRunning: false,
      contextTokens: 18155,
      contextWindow: 1_000_000,
      tokenUsage: 18178,
    });
    expect(done1?.usage).toMatchObject({
      inputTokens: 18155,
      outputTokens: 23,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thoughtTokens: 21,
      totalTokens: 18178,
    });

    await handle.send({ type: 'user', content: 'Turn 2' });
    const turn2 = await collectUntilDone(handle.events());
    const status2 = turn2.filter((e) => e.type === 'status').at(-1)?.data as Record<string, unknown>;
    const done2 = turn2.find((e) => e.type === 'done')?.data as { usage?: Record<string, unknown> };
    expect(status2).toMatchObject({
      status: 'Done',
      isRunning: false,
      contextTokens: 18252,
      contextWindow: 1_000_000,
      tokenUsage: 18178 + 18269,
    });
    expect(done2?.usage).toMatchObject({
      inputTokens: 2289,
      outputTokens: 17,
      cacheReadTokens: 15963,
      cacheCreationTokens: 0,
      thoughtTokens: 15,
      totalTokens: 18269,
    });
    expect(handle.getUsageSnapshot().tokenUsage).toBe(18178 + 18269);

    await handle.close();
  });
});
