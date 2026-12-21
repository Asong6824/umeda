import { describe, expect, it } from 'vitest';

import { isBotMcpServerAllowed } from './bot-runtime-policy.js';

describe('Bot MCP policy', () => {
  const policy = {
    mode: 'allowlist' as const,
    configured: ['custom-a'],
    catalog: [
      { name: 'umeda_memory', source: 'builtin' as const },
      { name: 'umeda_group_history', source: 'builtin' as const },
      { name: 'custom-a', source: 'custom' as const },
      { name: 'custom-b', source: 'custom' as const },
    ],
  };

  it('keeps Bot memory and the shared discovery gateways', () => {
    expect(isBotMcpServerAllowed(policy, 'umeda_memory')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'umeda_helper')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'cindy')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'umeda_group_history')).toBe(false);
  });

  it('enforces the custom MCP allowlist', () => {
    expect(isBotMcpServerAllowed(policy, 'custom-a')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'custom-b')).toBe(false);
  });

  it('allows a builtin capability server only when explicitly configured', () => {
    const withDocs = {
      mode: 'allowlist' as const,
      configured: ['umeda_docs'],
      catalog: [
        ...policy.catalog,
        { name: 'umeda_docs', source: 'builtin' as const },
      ],
    };
    // Mounting the docs toolset writes umeda_docs into the policy; without
    // that explicit mount the same server stays invisible.
    expect(isBotMcpServerAllowed(withDocs, 'umeda_docs')).toBe(true);
    expect(isBotMcpServerAllowed(policy, 'umeda_docs')).toBe(false);
    expect(
      isBotMcpServerAllowed(
        { ...withDocs, catalog: policy.catalog },
        'umeda_docs',
      ),
    ).toBe(false);
  });
});
