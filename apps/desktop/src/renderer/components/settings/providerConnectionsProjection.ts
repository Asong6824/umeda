import type { AgentKind, ProviderView } from '@cindy/model-providers';

/** Display origins only. Never project headers, credentials, paths or URL parameters. */
function routeOrigin(upstream: string | undefined): string | null {
  if (!upstream) return null;
  try {
    const url = new URL(upstream);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

/** Configured relationships, not eligibility, network health or observed execution. */
export function projectProviderConnections(providers: readonly ProviderView[], agent: AgentKind) {
  return providers.filter(provider => provider.agents.includes(agent)).map(provider => {
    const routing = provider.routing[agent];
    const models = (provider.models[agent] ?? []).map(model => {
      const route = model.selectedInterface?.route ?? model.route ?? routing?.modelInterface?.route;
      return {
        id: model.id,
        name: model.name || model.id,
        origin: routeOrigin(route?.baseUrl ?? routing?.upstream),
        protocol: route?.wireProtocol ?? routing?.wireProtocol ?? null,
        disabled: !!model.disabled || !!model.interfaceUnavailable,
      };
    });
    return {
      provider,
      origin: routeOrigin(routing?.upstream),
      disabled: !!provider.suspended || !!routing?.disabled,
      models,
    };
  });
}
