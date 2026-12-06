import { BUNDLED_CATALOG, buildUserProvider, type ProviderView } from '@cindy/model-providers';
import { ProvidersSection } from '../../../src/renderer/components/settings/ProvidersSection';
import { ctx, mountPage, subscription, forbid } from '../../ui-page/harness';

const gateway = buildUserProvider({
  id: 'preview-gateway', name: ctx.data.long ? 'Development Gateway with a deliberately long connection name for layout verification' : 'Development Gateway',
  runtimes: Object.fromEntries(['claude-code', 'codex', 'pi'].map(agent => [agent, {
    baseUrl: 'https://gateway.example.test/v1', wireProtocol: agent === 'claude-code' ? 'anthropic-messages' : 'openai-responses',
    models: [
      { id: 'preview-model-a', name: ctx.data.long ? 'A deliberately long model label spanning multiple words without losing its identity' : 'Model A' },
      { id: 'preview-model-b', name: 'Model B', route: { baseUrl: 'https://models.example.test/v1', wireProtocol: 'openai-chat' } },
      { id: 'preview-model-c', name: 'Model C', disabled: true },
      { id: 'preview-model-d', name: 'Model D' },
    ],
  }])),
}, { modelRegistry: BUNDLED_CATALOG.modelRegistry });
const deepseek = buildUserProvider({ id: 'preview-deepseek', name: 'DeepSeek · Preview', runtimes: {
  'claude-code': { baseUrl: 'https://api.deepseek.com', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
} }, { modelRegistry: BUNDLED_CATALOG.modelRegistry });
const providers: ProviderView[] = ctx.data.empty ? [] : [
  { ...gateway, connected: true }, { ...deepseek, connected: true },
  { ...gateway, id: 'preview-claude', name: 'Claude · Preview', agents: ['claude-code'], auth: { method: 'oauth', native: 'claude' }, access: undefined, connected: true },
  { ...gateway, id: 'preview-paused', name: 'Paused Connection', connected: true, suspended: true },
];
Object.assign(window, { providerOverviewFixture: { providers } });

void mountPage({
  route: '/settings?tab=providers',
  host: {
    openExternal: forbid('openExternal'),
    subscriptionAccounts: { command: async () => ({ configured: false, accounts: [], strategy: 'least' }), onChanged: subscription('accounts') },
    builtinApiKeyRemove: forbid('builtinApiKeyRemove'),
    maker: {
      listProviders: async () => ({ providers, dataOwnerId: null, ownerGeneration: 1 }),
      setProviderOrder: forbid('setProviderOrder'), setProviderPresentation: forbid('setProviderPresentation'),
      scanLocalCli: async () => ({ detections: [] }),
      requestProviderModelsAutoRefresh: async () => ({ ok: true }),
      listAvailableAgents: async () => ['claude-code', 'codex', 'pi'],
      onAgentsChanged: subscription('agents'), onProvidersChanged: subscription('providers'),
      fetchProviderAccountUsage: async () => ctx.data.error ? { status: 'unavailable', error: 'network' } : {
        status: 'ready', agent: 'claude-code', stale: false,
        snapshot: { kind: 'deepseek-balance', isAvailable: true, balances: [{ currency: 'USD', totalBalance: '42.50', grantedBalance: '2.50', toppedUpBalance: '40.00' }], fetchedAt: Date.now() },
      },
      onProviderCredentialsChanged: subscription('credentials'),
      localModelStatus: async () => ({ kind: 'ready' }), onLocalModelStatus: subscription('local-model'),
      llamaCppStatus: async () => ({ installed: false, supported: true, running: false, models: [] }),
      usage: {
        getClaudeSubscription: async () => ({ subscriptionType: 'pro', fiveHour: { utilization: 35, resetsAt: Math.floor(Date.now() / 1000) + 7200 }, sevenDay: { utilization: 82, resetsAt: Math.floor(Date.now() / 1000) + 172800 }, source: 'oauth-endpoint', updatedAt: Date.now() }),
        onClaudeSubscriptionChanged: subscription('claude-usage'),
      },
      auth: { onStateChanged: subscription('auth') },
    },
    deviceLink: {
      getState: async () => ({ remoteControlEnabled: false, linkStatus: 'disconnected' }),
      getStatus: async () => ({ connected: false }), listDevices: async () => ({ devices: [] }),
      onPresenceChanged: subscription('presence'), onStatusChanged: subscription('status'), onOwnershipChanged: subscription('ownership'),
      onRemotePush: subscription('remote-push'),
      onControlTargetChanged: subscription('control-target'), onControlledState: subscription('controlled-state'),
      onConnectionIssue: subscription('connection-issue'),
    },
  },
  render: () => <main className="flex h-screen flex-col p-6"><ProvidersSection /></main>,
});
