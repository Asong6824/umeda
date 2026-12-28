/**
 * 测试价值
 * - 生产入口与可观察结果：验证 resolveAntigravityBinaryPath、publishAntigravityModelsToCatalog、
 *   active-catalog 的 antigravity 运行时 Provider 投影，以及 Antigravity 会话经 piEnvironment
 *   本地 HTTP MCP 桥调用 umeda_helper（含 list_creation_works / get_current_session_id）时
 *   真实保留 sessionId/sessionInstanceId/agentKind 并在关闭后注销上下文。
 * - Bug／规则依据：2026-12-21 Antigravity 会话调用创作台账与自省工具统一报
 *   CAPABILITY_NOT_AVAILABLE（无法识别调用任务。）；piEnvironment.getSessionContext 遗漏
 *   'antigravity' 且 antigravity-host 未透传 sessionInstanceId/disposeSessionCtx。
 * - 现有覆盖缺口：原用例未覆盖 Antigravity 会话通过本地 HTTP MCP 桥执行 umeda_helper 工具。
 * - 最小失败输入：用 agentKind='antigravity' 调 getPiExtraSpawnConfig 注册真实 umeda_helper
 *   provider 并经 Streamable HTTP 发 initialize + call_tool(list_creation_works /
 *   get_current_session_id)，修复前返回 CAPABILITY_NOT_AVAILABLE。
 * - tier：unit（临时目录 + 本机 loopback HTTP 桥，无真实子进程）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_ANTIGRAVITY_MODELS, type Logger, type McpProvider } from '@umeda/maker-core';
import { createXdtHelperMcpServer } from '@umeda/mcps';
import { getActiveCatalog, setAntigravityModels } from '../active-catalog.js';
import {
  createDesktopAntigravityAuthAdapter,
  isAntigravityConnected,
  publishAntigravityModelsToCatalog,
  resetAntigravityHostStateForTests,
  resolveAntigravityBinaryPath,
} from '../antigravity-host.js';
import { getPiExtraSpawnConfig, shutdownPiEnvironment } from '../../mcp-integrations/piEnvironment.js';
import { configureOwnerContext } from '../../ownerContext.js';

function noopLogger(): Logger {
  const logger: Logger = {
    trace() {},
    debug() {},
    info() {},
    warn() {},
    error() {},
    fatal() {},
    child() {
      return logger;
    },
  };
  return logger;
}

async function readRpcResponse(resp: Response): Promise<unknown> {
  const text = await resp.text();
  const eventPayload = text
    .split(/\r?\n/)
    .find((line) => line.startsWith('data: '))
    ?.slice('data: '.length);
  return JSON.parse(eventPayload ?? text);
}

describe('antigravity-host', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await shutdownPiEnvironment();
    setAntigravityModels([], { tierName: null });
    resetAntigravityHostStateForTests();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves agy binary from explicit env override before PATH fallbacks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-agy-test-'));
    tempDirs.push(dir);
    const bin = path.join(dir, 'agy');
    fs.writeFileSync(bin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    expect(resolveAntigravityBinaryPath({ UMEDA_AGY_PATH: bin, PATH: '' }, dir)).toBe(bin);
    expect(resolveAntigravityBinaryPath({ PATH: '' }, dir)).toBeNull();
  });

  it('projects antigravity provider into active-catalog only when models are published', () => {
    expect(getActiveCatalog().providers.some((p) => p.id === 'antigravity')).toBe(false);

    publishAntigravityModelsToCatalog(DEFAULT_ANTIGRAVITY_MODELS);
    const catalog = getActiveCatalog();
    const provider = catalog.providers.find((p) => p.id === 'antigravity');
    expect(provider).toBeDefined();
    expect(provider?.agents).toEqual(['antigravity']);
    expect(provider?.models.antigravity?.map((m) => m.id)).toContain('gemini-4-neon');

    setAntigravityModels([]);
    expect(getActiveCatalog().providers.some((p) => p.id === 'antigravity')).toBe(false);
  });

  it('projects discovered tier into access.product and updates connection state on logout', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-agy-auth-'));
    tempDirs.push(dir);
    const bin = path.join(dir, 'agy');
    fs.writeFileSync(bin, '#!/bin/sh\necho ok\n', { mode: 0o755 });

    publishAntigravityModelsToCatalog(DEFAULT_ANTIGRAVITY_MODELS, { tierName: 'Google AI Ultra' });
    const provider = getActiveCatalog().providers.find((p) => p.id === 'antigravity');
    expect(provider?.access).toEqual({ kind: 'subscription', product: 'Google AI Ultra' });

    const logoutViaAcp = vi.fn(async () => true);
    const onAuthChanged = vi.fn();
    const ensureSharedGlobalSkills = vi.fn(async () => {});
    const adapter = createDesktopAntigravityAuthAdapter(bin, {
      logoutViaAcp,
      onAuthChanged,
      ensureSharedGlobalSkills,
    });
    expect(isAntigravityConnected()).toBe(true);
    expect((await adapter.getState()).authenticated).toBe(true);
    expect(await adapter.getAuthEnv()).toEqual({});
    expect(ensureSharedGlobalSkills).toHaveBeenCalledOnce();

    await adapter.logout();
    expect(logoutViaAcp).toHaveBeenCalledOnce();
    expect(onAuthChanged).toHaveBeenCalledOnce();
    expect(isAntigravityConnected()).toBe(false);
    expect((await adapter.getState()).authenticated).toBe(false);
  });

  it('preserves sessionId and sessionInstanceId for Antigravity umeda_helper calls over the local HTTP bridge', async () => {
    const ownerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-agy-owner-'));
    tempDirs.push(ownerDir);
    configureOwnerContext({
      read: () => ({ dataOwnerId: null, generation: 1, boundaryPending: false }),
      fallbackBaseDir: () => ownerDir,
    });
    const seenCreationContexts: Array<{ sessionId?: string; sessionInstanceId?: string; agentKind: string }> = [];
    const helperProvider: McpProvider = {
      name: 'umeda_helper',
      toClaudeSdkConfig: (ctx) => ({
        type: 'sdk',
        name: 'umeda_helper',
        instance: createXdtHelperMcpServer(
          {
            authorizeCall: async ({ sessionId }) =>
              sessionId
                ? { ok: true }
                : { ok: false, errorCode: 'CAPABILITY_NOT_AVAILABLE', message: '无法识别调用任务。' },
            creationStudio: async (context, request) => {
              seenCreationContexts.push({
                sessionId: context.sessionId,
                sessionInstanceId: context.sessionInstanceId,
                agentKind: context.agentKind,
              });
              return { ok: true, operation: request.operation, works: [] };
            },
          },
          {
            agentKind: ctx.agentKind === 'codex' ? 'codex' : ctx.agentKind === 'pi' ? 'pi' : 'claude-code',
            workingDir: ctx.workingDir,
            ...(ctx.getSessionContext ? { getSessionContext: ctx.getSessionContext } : {}),
            sessionId: ctx.sessionId,
            vendorOptions: ctx.vendorOptions,
          },
        ),
      }),
    };

    const extra = await getPiExtraSpawnConfig([helperProvider], noopLogger(), {
      agentKind: 'antigravity',
      sessionId: 'agy-task-1',
      sessionInstanceId: 'agy-inst-1',
      workingDir: '/tmp/video-project',
    });

    const helperServer = extra?.mcpBridge?.servers.find((s) => s.name === 'umeda_helper');
    expect(helperServer).toBeDefined();
    expect(helperServer!.url).toContain('session=agy-task-1');
    expect(helperServer!.url).toContain('instance=agy-inst-1');

    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${extra!.mcpBridge!.token}`,
    };

    const initResp = await fetch(helperServer!.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'agy-test', version: '1.0.0' },
        },
      }),
    });
    expect(initResp.status).toBe(200);
    const mcpSessionId = initResp.headers.get('mcp-session-id');
    expect(mcpSessionId).toBeTruthy();

    const callHelper = async (id: number, name: string, args: Record<string, unknown> = {}) => {
      const resp = await fetch(helperServer!.url, {
        method: 'POST',
        headers: { ...headers, 'mcp-session-id': mcpSessionId! },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name: 'call_tool', arguments: { name, args } },
        }),
      });
      expect(resp.status).toBe(200);
      const rpc = (await readRpcResponse(resp)) as {
        result: { content: Array<{ text: string }> };
      };
      return JSON.parse(rpc.result.content[0]!.text) as Record<string, unknown>;
    };

    const creationResult = await callHelper(2, 'list_creation_works');
    expect(creationResult).toMatchObject({ ok: true, operation: 'list_works', works: [] });
    expect(seenCreationContexts).toEqual([
      { sessionId: 'agy-task-1', sessionInstanceId: 'agy-inst-1', agentKind: 'antigravity' },
    ]);

    const currentSessionResult = await callHelper(3, 'get_current_session_id');
    expect(currentSessionResult).toMatchObject({
      ok: true,
      session_id: 'agy-task-1',
      agent_kind: 'antigravity',
      working_dir: '/tmp/video-project',
    });

    extra!.disposeSessionCtx?.();
    const afterDispose = await fetch(helperServer!.url, {
      method: 'POST',
      headers: { ...headers, 'mcp-session-id': mcpSessionId! },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'call_tool', arguments: { name: 'get_current_session_id', args: {} } },
      }),
    });
    expect(afterDispose.status).toBe(401);
  });
});
