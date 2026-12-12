import { describe, expect, it } from 'vitest';

import { findUnenforcedCapabilityRoutes } from '@cindy/maker-core';

import { buildDesktopCapabilityRoutingPolicy } from '../capability-routing.js';

function codexPluginRoutes(cindyBrowserEnabled: boolean, codexBrowserUseAvailable = true) {
  return buildDesktopCapabilityRoutingPolicy({
    cindyBrowserEnabled,
    codexBrowserUseAvailable,
  }).overrides.filter(
    (override) =>
      override.source.kind === 'harness-plugin'
      && override.source.harness === 'codex'
      && override.source.surface === 'plugin'
      && override.capabilityId !== 'output-delivery',
  );
}

describe('buildDesktopCapabilityRoutingPolicy', () => {
  it('disables both official Codex browser surfaces when Cindy Browser is enabled', () => {
    const routes = codexPluginRoutes(true);

    expect(routes.map((route) => route.source.id)).toEqual([
      'unified-computer-use@openai-bundled',
      'computer-use@openai-bundled',
      'browser@openai-bundled',
      'chrome@openai-bundled',
    ]);
    expect(routes.slice(1)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          invocation: 'disabled',
          replacement: { kind: 'cindy-plugin', id: 'browser' },
        }),
      ]),
    );
  });

  it('leaves Chrome available while disabling the unsupported in-app Browser', () => {
    const routes = codexPluginRoutes(false, true);

    expect(routes.map((route) => route.source.id)).toEqual([
      'unified-computer-use@openai-bundled',
      'computer-use@openai-bundled',
      'browser@openai-bundled',
    ]);
  });

  it('also disables the privileged Browser MCP surface when Cindy Browser owns the capability', () => {
    const routes = buildDesktopCapabilityRoutingPolicy({
      cindyBrowserEnabled: true,
      codexBrowserUseAvailable: true,
      codexBrowserUseProvisioned: true,
    }).overrides;

    expect(routes).toContainEqual(expect.objectContaining({
      invocation: 'disabled',
      source: expect.objectContaining({ surface: 'mcp', id: 'node_repl' }),
      replacement: { kind: 'cindy-plugin', id: 'browser' },
    }));
  });

  it('keeps the node_repl disable when the provisioned companion fails its readiness probe', () => {
    // Spawn supplied a full node_repl transport (provisioned), then the
    // session-time Chrome readiness probe failed. The per-thread disable
    // merges onto the real transport and is required — dropping it would
    // leave the privileged node_repl surface enabled.
    const policy = buildDesktopCapabilityRoutingPolicy({
      cindyBrowserEnabled: false,
      codexBrowserUseAvailable: false,
      codexBrowserUseProvisioned: true,
    });

    const nodeReplRoute = policy.overrides.find(
      (route) => route.source.surface === 'mcp' && route.source.id === 'node_repl',
    );
    expect(nodeReplRoute).toMatchObject({ invocation: 'disabled' });
    expect(nodeReplRoute?.replacement).toBeUndefined();
  });

  it('fails closed without claiming a replacement when neither browser runtime is available', () => {
    const policy = buildDesktopCapabilityRoutingPolicy({
      cindyBrowserEnabled: false,
      codexBrowserUseAvailable: false,
      codexBrowserUseProvisioned: false,
    });
    const routes = policy.overrides.filter(
      (route) =>
        route.source.id !== 'computer-use@openai-bundled'
        && route.source.surface === 'plugin'
        && route.capabilityId !== 'output-delivery',
    );

    expect(routes.map((route) => route.source.id)).toEqual([
      'unified-computer-use@openai-bundled',
      'browser@openai-bundled',
      'chrome@openai-bundled',
    ]);
    expect(routes.every((route) => route.replacement === undefined)).toBe(true);
    // The unprovisioned spawn config has no node_repl entry; a per-thread
    // `mcp_servers.node_repl.enabled=false` on codex 0.145.0 would synthesize
    // a transport-less entry and fail every thread/start with "invalid
    // transport" (-32600). The route must be absent, not merely unreplaced.
    expect(policy.overrides.some(
      (route) => route.source.surface === 'mcp' && route.source.id === 'node_repl',
    )).toBe(false);
  });

  it('drops the node_repl MCP route when Cindy Browser owns the capability but the companion was not provisioned', () => {
    const policy = buildDesktopCapabilityRoutingPolicy({
      cindyBrowserEnabled: true,
      codexBrowserUseAvailable: false,
      codexBrowserUseProvisioned: false,
    });

    expect(policy.overrides.some(
      (route) => route.source.surface === 'mcp' && route.source.id === 'node_repl',
    )).toBe(false);
    // The plugin-wide disable does not synthesize an mcp_servers entry and
    // must stay in force.
    expect(policy.overrides).toContainEqual(expect.objectContaining({
      invocation: 'disabled',
      source: expect.objectContaining({ surface: 'plugin', id: 'chrome@openai-bundled' }),
    }));
  });

  it('keeps remote Chrome available without claiming the local Cindy Browser replacement', () => {
    const policy = buildDesktopCapabilityRoutingPolicy({
      cindyComputerAvailable: false,
      cindyBrowserEnabled: true,
      codexBrowserUseAvailable: true,
      remoteHostId: 'remote-browser-host',
    });
    const browserRoutes = policy.overrides.filter(
      (route) => route.capabilityId === 'browser-use',
    );

    expect(browserRoutes).toEqual([
      expect.objectContaining({
        invocation: 'disabled',
        source: expect.objectContaining({
          surface: 'plugin',
          id: 'browser@openai-bundled',
        }),
      }),
    ]);
    expect(browserRoutes[0]?.replacement).toBeUndefined();
  });
});

describe('desktop capability routing stays enforceable', () => {
  const variants = [true, false, undefined].flatMap((cindyBrowserEnabled) =>
    [true, false].flatMap((codexBrowserUseAvailable) =>
      [true, false].flatMap((codexBrowserUseProvisioned) =>
        [undefined, 'remote-1'].flatMap((remoteHostId) =>
          [true, false].map((cindyComputerAvailable) => ({
            cindyBrowserEnabled,
            codexBrowserUseAvailable,
            codexBrowserUseProvisioned,
            remoteHostId,
            cindyComputerAvailable,
          })),
        ),
      ),
    ),
  );

  it('only emits routes that a harness adapter applies', () => {
    for (const variant of variants) {
      expect(findUnenforcedCapabilityRoutes(buildDesktopCapabilityRoutingPolicy(variant)))
        .toEqual([]);
    }
  });

  it('keeps the Codex unified Computer Use plugin disabled in every runtime', () => {
    // 测试价值
    // - 生产入口与可观察结果:buildDesktopCapabilityRoutingPolicy —— 每个 Codex 线程
    //   的工具面里都不出现第二个 Computer Use 入口(cua_repl)。
    // - Bug／规则依据:该插件的浏览器面依赖 Codex 桌面端进程注入的管道,电脑面绕过
    //   Cindy 的 Computer Use 开关与守卫;路由表此前完全没有覆盖它。
    // - 现有覆盖缺口:相邻用例只断言 browser / chrome / computer-use 三条路由。
    // - 最小失败输入:任一运行时组合(含 remoteHostId)下缺少该 disabled 路由。
    // - tier:unit(纯策略函数)。
    for (const variant of variants) {
      const route = buildDesktopCapabilityRoutingPolicy(variant).overrides.find(
        (candidate) =>
          candidate.source.kind === 'harness-plugin'
          && candidate.source.harness === 'codex'
          && candidate.source.surface === 'plugin'
          && candidate.source.id === 'unified-computer-use@openai-bundled',
      );
      expect(route).toMatchObject({ invocation: 'disabled' });
      // 无 replacement 才能在远端宿主上保留(带 cindy-host replacement 的路由会被
      // buildCodexSessionCapabilityRoutingPolicy 在远端丢弃)。
      expect(route?.replacement).toBeUndefined();
    }
  });

  it('hides vendor-UI output surfaces in every runtime', () => {
    for (const variant of variants) {
      const sources = buildDesktopCapabilityRoutingPolicy(variant).overrides
        .filter((route) => route.capabilityId === 'output-delivery')
        .map((route) => `${route.source.harness}:${route.source.surface}:${route.source.id}:${route.invocation}`);
      expect(sources).toEqual([
        'claude-code:tool:SendUserFile:disabled',
        'claude-code:tool:Artifact:disabled',
        'claude-code:mcp:claude.ai Claude Docs:disabled',
        'claude-code:skill:artifact-design:disabled',
        'claude-code:skill:artifact-diagramming:disabled',
        'claude-code:skill:artifact-capabilities:disabled',
        'claude-code:skill:anthropic-skills:docs:disabled',
        'codex:plugin:visualize@openai-bundled:disabled',
      ]);
    }
  });
});
