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

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
import { LOCAL_AGENT_CLIENT } from '../../base-agent.js';
import {
  AcpRpcError,
  AntigravityAgent,
  buildAntigravityForkMeta,
  isAntigravityForkFallbackError,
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

    // Per-turn fork passes _meta.jetbrains.air.fork.messageId (CLI 1.5.28+).
    const anchoredFake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { fork: {}, close: {} } },
          };
        }
        if (method === 'session/fork') return { sessionId: 'agy-forked-3' };
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const anchoredAgent = new AntigravityAgent(createDeps(), {
      createTransport: () => anchoredFake.transport,
    });
    const anchoredResult = await anchoredAgent.forkSdkSession({
      sourceSdkSessionId: 'agy-src-1',
      upToMessageId: 'step-5',
      workingDir: '/tmp/work',
    });
    expect(anchoredResult.newSdkSessionId).toBe('agy-forked-3');
    expect(anchoredFake.sentRequests.find((r) => r.method === 'session/fork')?.params).toMatchObject({
      sessionId: 'agy-src-1',
      cwd: '/tmp/work',
      _meta: buildAntigravityForkMeta('step-5'),
    });
  });

  /**
   * 测试价值
   * - 生产入口与可观察结果：AntigravityAgent.startSession + handle.send / previewRewindFiles / commitRewindFiles
   *   验证成功轮次输出 nativeForkAnchor、取消轮次不输出锚点、原地 per-turn session/fork 与首轮 session/new 重置。
   * - Bug／规则依据：Antigravity 编辑重发真实现（ACP 1.5.28+ per-turn fork + 首轮空会话替换）。
   * - 现有覆盖缺口：此前 AntigravityAgent.capabilities.rewind.supported 为 false，无 rewind 与 messageId 锚点测试。
   * - 最小失败输入：内存 fake ACP transport 驱动 2 轮对话（含 cancelled 轮）后连续触发锚点回退与首轮回退。
   * - tier：unit（内存 fake transport，零真实子进程）。
   */
  it('emits nativeForkAnchor on completed turns and rewinds live sessions via per-turn fork or fresh session', async () => {
    let promptCall = 0;
    let newCall = 0;
    const fake = createFakeAcpTransport({
      async onRequest(method, params, { sendNotification }) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { fork: {}, close: {}, additionalDirectories: {} },
            },
          };
        }
        if (method === 'session/new') {
          newCall += 1;
          return {
            sessionId: newCall === 1 ? 'agy-live-1' : 'agy-fresh-3',
            modes: {
              currentModeId: 'default',
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'accept-edits', name: 'Accept Edits' },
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
                  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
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
                ],
              },
            ],
          };
        }
        if (method === 'session/fork') {
          return {
            sessionId: 'agy-fork-2',
            modes: {
              currentModeId: 'accept-edits',
              availableModes: [
                { id: 'default', name: 'Default' },
                { id: 'accept-edits', name: 'Accept Edits' },
              ],
            },
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'gemini-4-hydrogen',
                options: [
                  { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                  { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
                ],
              },
            ],
          };
        }
        if (method === 'session/set_config_option' || method === 'session/set_mode' || method === 'session/close') {
          return {};
        }
        if (method === 'session/prompt') {
          promptCall += 1;
          const sid = String(params?.sessionId);
          if (promptCall === 1) {
            sendNotification('session/update', {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_thought_chunk',
                messageId: 'step-1',
                content: { type: 'text', text: 'thinking' },
              },
            });
            sendNotification('session/update', {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                messageId: 'step-2',
                content: { type: 'text', text: 'OK1' },
              },
            });
            return { stopReason: 'end_turn' };
          }
          if (promptCall === 2) {
            sendNotification('session/update', {
              sessionId: sid,
              update: {
                sessionUpdate: 'agent_message_chunk',
                messageId: 'step-4',
                content: { type: 'text', text: 'partial' },
              },
            });
            return { stopReason: 'cancelled' };
          }
          sendNotification('session/update', {
            sessionId: sid,
            update: {
              sessionUpdate: 'agent_message_chunk',
              messageId: 'step-9',
              content: { type: 'text', text: 'OK-after-rewind' },
            },
          });
          return { stopReason: 'end_turn' };
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const deps = createDeps();
    deps.runtimeConfig.systemPrompt = 'HOST_SYS_PROMPT';
    const agent = new AntigravityAgent(deps, {
      createTransport: () => fake.transport,
    });
    expect(agent.capabilities.rewind.supported).toBe(true);

    const handle = await agent.startSession({
      workingDir: '/tmp/work',
      model: 'gemini-4-hydrogen',
      effort: 'low',
      permissionMode: 'acceptEdits',
    });

    const iter = handle.events()[Symbol.asyncIterator]();
    const firstEvt = await iter.next();
    expect(firstEvt.value).toMatchObject({ type: 'session_id', data: 'agy-live-1' });

    const collectTurn = async (): Promise<AgentEvent[]> => {
      const out: AgentEvent[] = [];
      while (true) {
        const next = await iter.next();
        if (next.done) break;
        out.push(next.value);
        if (next.value.type === 'done') break;
      }
      return out;
    };

    // Turn 1: completed turn emits nativeForkAnchor with the latest step messageId.
    await handle.send({ type: 'user', content: 'turn 1' });
    const t1 = await collectTurn();
    const t1Done = t1.find((e) => e.type === 'done');
    expect(t1Done?.agentMeta).toEqual({
      nativeForkAnchor: {
        agentKind: 'antigravity',
        sdkSessionId: 'agy-live-1',
        kind: 'message',
        id: 'step-2',
      },
    });

    // Turn 2: cancelled turn omits nativeForkAnchor.
    await handle.send({ type: 'user', content: 'turn 2' });
    const t2 = await collectTurn();
    const t2Done = t2.find((e) => e.type === 'done');
    expect(t2Done?.data).toMatchObject({ status: 'cancelled' });
    expect(t2Done?.agentMeta).toBeUndefined();

    // Preview returns empty diff (file preview is owned by Desktop Git shadow savepoints).
    expect(await handle.previewRewindFiles?.('')).toEqual({
      canRewind: true,
      filesChanged: [],
      insertions: 0,
      deletions: 0,
    });

    // Rewind to turn 1 anchor via in-place session/fork.
    const forkRewind = await handle.commitRewindFiles?.('', 'step-2', {
      tailTurnsToDrop: 1,
      lastTurnId: 'step-2',
    });
    expect(forkRewind).toEqual({ sdkSessionId: 'agy-fork-2' });
    expect(handle.id).toBe('agy-fork-2');
    expect((await iter.next()).value).toMatchObject({ type: 'session_id', data: 'agy-fork-2' });
    expect(fake.sentRequests.find((r) => r.method === 'session/fork')?.params).toMatchObject({
      sessionId: 'agy-live-1',
      cwd: '/tmp/work',
      _meta: buildAntigravityForkMeta('step-2'),
    });
    expect(
      fake.sentRequests.some(
        (r) => r.method === 'session/close' && (r.params as { sessionId?: string })?.sessionId === 'agy-live-1',
      ),
    ).toBe(true);

    // Resend after fork targets agy-fork-2 and does NOT re-inject host_context.
    await handle.send({ type: 'user', content: 'edited turn 2' });
    await collectTurn();
    const prompt3 = fake.sentRequests.filter((r) => r.method === 'session/prompt')[2]?.params as {
      sessionId: string;
      prompt: Array<{ type: string; text?: string }>;
    };
    expect(prompt3.sessionId).toBe('agy-fork-2');
    expect(prompt3.prompt.some((b) => b.text?.includes('HOST_SYS_PROMPT'))).toBe(false);

    // Rewind to native thread start replaces with a fresh session/new and re-injects host_context.
    const freshRewind = await handle.commitRewindFiles?.('', '', {
      tailTurnsToDrop: 1,
      rewindsToNativeThreadStart: true,
    });
    expect(freshRewind).toEqual({ sdkSessionId: 'agy-fresh-3' });
    expect(handle.id).toBe('agy-fresh-3');
    expect((await iter.next()).value).toMatchObject({ type: 'session_id', data: 'agy-fresh-3' });
    expect(
      fake.sentRequests.some(
        (r) => r.method === 'session/close' && (r.params as { sessionId?: string })?.sessionId === 'agy-fork-2',
      ),
    ).toBe(true);

    await handle.send({ type: 'user', content: 'edited turn 1' });
    await collectTurn();
    const prompt4 = fake.sentRequests.filter((r) => r.method === 'session/prompt')[3]?.params as {
      sessionId: string;
      prompt: Array<{ type: string; text?: string }>;
    };
    expect(prompt4.sessionId).toBe('agy-fresh-3');
    expect(prompt4.prompt.some((b) => b.text?.includes('HOST_SYS_PROMPT'))).toBe(true);

    // Fallback classifier distinguishes fork-point / conversation-level rejections
    // (including agy acp -32603 subagent refusal) from auth, busy, transient, and non-fork errors.
    expect(
      isAntigravityForkFallbackError(
        new AcpRpcError({ code: -32602, message: 'fork point message not found' }, 'session/fork'),
      ),
    ).toBe(true);
    expect(
      isAntigravityForkFallbackError(
        new AcpRpcError(
          {
            code: -32603,
            message:
              'Failed to fork session 2bfe4a48-9f0c-4df7-9ca4-6367e71a76ff: failed to fork conversation 2bfe4a48-9f0c-4df7-9ca4-6367e71a76ff: forking is not supported for conversations that have invoked subagents',
          },
          'session/fork',
        ),
      ),
    ).toBe(true);
    expect(
      isAntigravityForkFallbackError(new NotSupportedError('fork', { supported: false, reason: 'sdk-missing' })),
    ).toBe(true);
    for (const nonFallback of [
      new AcpRpcError({ code: -32000, message: 'Authentication required' }, 'session/fork'),
      new AcpRpcError({ code: -32603, message: 'Failed to fork session s1: 401 Unauthorized' }, 'session/fork'),
      new AcpRpcError({ code: -32603, message: 'Failed to fork session s1: context deadline exceeded' }, 'session/fork'),
      new AcpRpcError({ code: -32603, message: 'Failed to fork session s1: conversation is busy' }, 'session/fork'),
      new AcpRpcError({ code: -32603, message: 'internal server error' }, 'session/fork'),
      new AcpRpcError({ code: -32603, message: 'forking is not supported' }, 'initialize'),
      new Error('Antigravity session closed during rewind'),
    ]) {
      expect(isAntigravityForkFallbackError(nonFallback)).toBe(false);
    }

    await handle.close();

    // Concurrent close while session/fork is in flight must reject instead of returning stale sdkSessionId.
    let resolveFork!: (value: unknown) => void;
    const closeRaceFake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { fork: {}, close: {} } },
          };
        }
        if (method === 'session/new') return { sessionId: 'agy-race-1' };
        if (method === 'session/fork') {
          return new Promise((resolve) => {
            resolveFork = resolve;
          });
        }
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const closeRaceAgent = new AntigravityAgent(createDeps(), {
      createTransport: () => closeRaceFake.transport,
    });
    const raceHandle = await closeRaceAgent.startSession({
      workingDir: '/tmp/work',
      model: 'gemini-4-neon',
    });
    const rewindPromise = raceHandle.commitRewindFiles!('', 'step-1', { lastTurnId: 'step-1' });
    await Promise.resolve();
    const closePromise = raceHandle.close();
    resolveFork({ sessionId: 'agy-race-forked' });
    await expect(rewindPromise).rejects.toThrow();
    await closePromise;

    // Falling back from session/resume to session/new must still inject <host_context>.
    const fallbackNewFake = createFakeAcpTransport({
      async onRequest(method) {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } },
          };
        }
        if (method === 'session/resume') throw new Error('session not found');
        if (method === 'session/new') return { sessionId: 'agy-fallback-new' };
        if (method === 'session/prompt') return { stopReason: 'end_turn' };
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const fallbackDeps = createDeps();
    fallbackDeps.runtimeConfig.systemPrompt = 'HOST_SYS_AFTER_RESUME_FALLBACK';
    const fallbackAgent = new AntigravityAgent(fallbackDeps, {
      createTransport: () => fallbackNewFake.transport,
    });
    const fallbackHandle = await fallbackAgent.startSession({
      workingDir: '/tmp/work',
      model: 'gemini-4-neon',
      resumeSessionId: 'agy-missing-old',
    });
    await fallbackHandle.send({ type: 'user', content: 'hello' });
    const fallbackPrompt = fallbackNewFake.sentRequests.find((r) => r.method === 'session/prompt')?.params as {
      prompt: Array<{ type: string; text?: string }>;
    };
    expect(fallbackPrompt.prompt.some((b) => b.text?.includes('HOST_SYS_AFTER_RESUME_FALLBACK'))).toBe(true);
    await fallbackHandle.close();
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

/**
 * 测试价值
 * - 生产入口与可观察结果：通过 AntigravityAgent.listAgentSkills / listAgentCommands /
 *   listCustomizations / startSession 公共方法，验证 Antigravity 能发现全局（~/.agents/skills、
 *   ~/.gemini/config/skills）与工作区（.agents/.agent/_agents/_agent 沿 cwd 上溯至 Git 根）
 *   及托管 Skill，遵循 1 层深度、仓库边界与禁用过滤，并在会话启动时把托管/伙伴自有 Skill 以
 *   实体副本挂载到 additionalDirectories、setExtraDirs 不丢失、关闭/失败时清理临时目录。
 * - Bug／规则依据：2026-12-27 Umeda 内 Antigravity（agy）无法加载 Skill，输入 `/` 面板不显示任何 Skill。
 * - 现有覆盖缺口：AntigravityAgent 原未覆盖 BaseAgent.listAgentSkills / listCustomizations /
 *   listAgentCommands，也未测试托管 Skill 经 additionalDirectories 实体副本挂载与回收。
 * - 最小失败输入：带 ~/.agents/skills 与工作区 .agents/skills 的临时目录上调用 listAgentSkills，
 *   修复前恒返回 `{ skills: [] }`。
 * - tier：unit（临时目录 + 进程内内存 fake ACP transport，无真实子进程）。
 */
describe('AntigravityAgent skill discovery and managed skill staging', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function mkTempRoot(prefix = 'agy-skills-test-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempRoots.push(dir);
    return dir;
  }

  function writeSkill(baseDir: string, relativeRoot: string, folderName: string, fmName = folderName): string {
    const skillDir = path.join(baseDir, relativeRoot, folderName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---\nname: ${fmName}\ndescription: Description for ${fmName}\n---\n# ${fmName}\n`,
    );
    return skillDir;
  }

  it('discovers user, workspace, and managed skills with Git boundary, depth=1, dedupe, and remote isolation', async () => {
    const root = mkTempRoot();
    const fakeHome = path.join(root, 'home');
    const repo = path.join(root, 'repo');
    const cwd = path.join(repo, 'apps', 'web');
    const managedRoot = path.join(root, 'managed');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });

    const sharedGlobal = writeSkill(fakeHome, path.join('.agents', 'skills'), 'baoyu-translate');
    writeSkill(fakeHome, path.join('.gemini', 'config', 'skills'), 'agy-native-only', 'agy-native-cmd');
    // Symlink in ~/.gemini/config/skills pointing to ~/.agents/skills should dedupe cleanly.
    fs.symlinkSync(
      sharedGlobal,
      path.join(fakeHome, '.gemini', 'config', 'skills', 'baoyu-translate'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    // Depth-2 nested skill must NOT be listed because `agy` only scans one level deep.
    writeSkill(fakeHome, path.join('.agents', 'skills', 'ns'), 'nested-ignored');
    // Workspace roots: .agents, .agent, _agents, _agent up to nearest .git root.
    const localOverride = writeSkill(cwd, path.join('.agents', 'skills'), 'baoyu-translate');
    writeSkill(cwd, path.join('.agent', 'skills'), 'dot-agent-skill');
    writeSkill(repo, path.join('_agents', 'skills'), 'under-agents-skill');
    writeSkill(repo, path.join('_agent', 'skills'), 'under-agent-skill');
    // Above Git root must be ignored.
    writeSkill(root, path.join('.agents', 'skills'), 'above-git-root');
    // Escape symlink outside repo must be rejected.
    const escapedTarget = writeSkill(root, 'outside', 'escaped-skill');
    fs.symlinkSync(
      escapedTarget,
      path.join(cwd, '.agents', 'skills', 'escaped-skill'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const managedSkillDir = writeSkill(managedRoot, '', 'learn');
    const agent = new AntigravityAgent(
      {
        ...createDeps(),
        getManagedSkills: async () => [
          {
            kind: 'agent-skill',
            name: 'learn',
            description: 'Cindy managed learn',
            source: 'skill',
            scope: 'user',
            path: path.join(managedSkillDir, 'SKILL.md'),
            enabled: true,
            claudeCommandName: 'cindy:learn',
          },
        ],
      },
      { homeDir: fakeHome },
    );

    expect(agent.listAgentCommands().map((cmd) => cmd.name)).toEqual(['compact']);

    const result = await agent.listAgentSkills({ workingDir: cwd });
    const names = result.skills.map((skill) => skill.name);
    expect(names).toEqual(expect.arrayContaining([
      'agy-native-cmd',
      'baoyu-translate',
      'dot-agent-skill',
      'learn',
      'under-agent-skill',
      'under-agents-skill',
    ]));
    expect(names).not.toContain('nested-ignored');
    expect(names).not.toContain('above-git-root');
    expect(names).not.toContain('escaped-skill');
    // Workspace override precedes global entry for the same skill name.
    const translateMatches = result.skills.filter((skill) => skill.name === 'baoyu-translate');
    expect(translateMatches).toHaveLength(2);
    expect(translateMatches[0]?.scope).toBe('repo');
    expect(fs.realpathSync(translateMatches[0]!.path!)).toBe(
      fs.realpathSync(path.join(localOverride, 'SKILL.md')),
    );
    // Remote SSH requests must never leak local skills.
    expect(await agent.listAgentSkills({ workingDir: cwd, remoteHostId: 'ssh-1' })).toEqual({
      skills: [],
    });
  });

  it('stages allowed managed and bot own skills as self-contained dirs, preserves them across setExtraDirs, and cleans up on close/error', async () => {
    const root = mkTempRoot('agy-stage-test-');
    const cwd = path.join(root, 'workspace');
    const extraDir = path.join(root, 'extra-docs');
    fs.mkdirSync(cwd, { recursive: true });
    fs.mkdirSync(extraDir, { recursive: true });

    const enabledManagedDir = writeSkill(root, 'managed', 'cindy-skill-creator');
    const disabledManagedDir = writeSkill(root, 'managed', 'disabled-skill');
    const botOwnSkillDir = writeSkill(root, 'bot-own', 'daily-digest');

    const observedAdditionalDirs: string[][] = [];
    const fake = createFakeAcpTransport({
      onRequest: async (method, params) => {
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
          observedAdditionalDirs.push([...((params?.additionalDirectories as string[] | undefined) ?? [])]);
          return { sessionId: 'agy-stage-1' };
        }
        if (method === 'session/resume') {
          observedAdditionalDirs.push([...((params?.additionalDirectories as string[] | undefined) ?? [])]);
          return {};
        }
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });

    const agent = new AntigravityAgent(
      {
        ...createDeps(),
        getDisabledSkillPaths: () => [disabledManagedDir],
        getManagedSkills: async () => [
          {
            kind: 'agent-skill',
            name: 'cindy-skill-creator',
            source: 'skill',
            scope: 'user',
            path: path.join(enabledManagedDir, 'SKILL.md'),
            enabled: true,
            claudeCommandName: 'cindy:cindy-skill-creator',
          },
          {
            kind: 'agent-skill',
            name: 'disabled-skill',
            source: 'skill',
            scope: 'user',
            path: path.join(disabledManagedDir, 'SKILL.md'),
            enabled: true,
            claudeCommandName: 'cindy:disabled-skill',
          },
        ],
      },
      { createTransport: () => fake.transport },
    );

    const handle = await agent.startSession({
      workingDir: cwd,
      model: 'gemini-4-neon',
      botRuntimeProfile: {
        botId: 'bot-1',
        profileVersion: 1,
        mcpPolicy: { mode: 'allowlist', configured: [], catalog: [] },
        toolsetPolicy: { mode: 'allowlist', configured: [], catalog: [] },
        skillPolicy: {
          mode: 'allowlist',
          configured: ['cindy-skill-creator', 'disabled-skill'],
          catalog: [
            {
              name: 'cindy-skill-creator',
              path: path.join(enabledManagedDir, 'SKILL.md'),
              enabled: true,
            },
            {
              name: 'disabled-skill',
              path: path.join(disabledManagedDir, 'SKILL.md'),
              enabled: true,
            },
          ],
          ownSkills: [{ name: 'daily-digest', path: botOwnSkillDir }],
        },
      },
    });

    expect(observedAdditionalDirs).toHaveLength(1);
    expect(observedAdditionalDirs[0]).toHaveLength(1);
    const stagedDir = observedAdditionalDirs[0]![0]!;
    const stagedSkillsRoot = path.join(stagedDir, '.agents', 'skills');
    // Staged skills must be real copied directories (not symlinks escaping stagedDir) so agy acp loads them.
    expect(fs.lstatSync(path.join(stagedSkillsRoot, 'cindy-skill-creator')).isSymbolicLink()).toBe(false);
    expect(fs.existsSync(path.join(stagedSkillsRoot, 'cindy-skill-creator', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(stagedSkillsRoot, 'daily-digest', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(stagedSkillsRoot, 'disabled-skill'))).toBe(false);

    // Updating user extraDirs must retain the staged skills directory.
    await handle.setExtraDirs?.([extraDir]);
    expect(observedAdditionalDirs[1]).toEqual([extraDir, stagedDir]);

    await handle.close();
    expect(fs.existsSync(stagedDir)).toBe(false);

    // Review / hostToolsOnly sessions must not stage managed skills at all.
    const reviewDirs: Array<string[] | undefined> = [];
    const reviewFake = createFakeAcpTransport({
      onRequest: async (method, params) => {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { additionalDirectories: {}, close: {} } },
          };
        }
        if (method === 'session/new') {
          reviewDirs.push(params?.additionalDirectories as string[] | undefined);
          return { sessionId: 'agy-review-1' };
        }
        if (method === 'session/close') return {};
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const reviewAgent = new AntigravityAgent(
      {
        ...createDeps(),
        getManagedSkills: async () => [
          {
            kind: 'agent-skill',
            name: 'cindy-skill-creator',
            source: 'skill',
            scope: 'user',
            path: path.join(enabledManagedDir, 'SKILL.md'),
            enabled: true,
            claudeCommandName: 'cindy:cindy-skill-creator',
          },
        ],
      },
      { createTransport: () => reviewFake.transport },
    );
    const reviewHandle = await reviewAgent.startSession({
      workingDir: cwd,
      model: 'gemini-4-neon',
      reviewMode: true,
      [LOCAL_AGENT_CLIENT]: { url: 'http://127.0.0.1:0', token: 'test', hostToolsOnly: true },
    });
    expect(reviewDirs).toEqual([undefined]);
    await reviewHandle.close();

    // Startup failure after staging must still clean up the staged directory.
    let failedStagedDir: string | undefined;
    const failFake = createFakeAcpTransport({
      onRequest: async (method, params) => {
        if (method === 'initialize') {
          return {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { additionalDirectories: {} } },
          };
        }
        if (method === 'session/new') {
          failedStagedDir = (params?.additionalDirectories as string[] | undefined)?.[0];
          throw new Error('session/new rejected');
        }
        throw new Error(`Unexpected method ${method}`);
      },
    });
    const failAgent = new AntigravityAgent(
      {
        ...createDeps(),
        getManagedSkills: async () => [
          {
            kind: 'agent-skill',
            name: 'cindy-skill-creator',
            source: 'skill',
            scope: 'user',
            path: path.join(enabledManagedDir, 'SKILL.md'),
            enabled: true,
            claudeCommandName: 'cindy:cindy-skill-creator',
          },
        ],
      },
      { createTransport: () => failFake.transport },
    );
    await expect(
      failAgent.startSession({ workingDir: cwd, model: 'gemini-4-neon' }),
    ).rejects.toBeInstanceOf(
      AgentStartupStoppedError,
    );
    expect(failedStagedDir).toBeTruthy();
    expect(fs.existsSync(failedStagedDir!)).toBe(false);
  });
});
