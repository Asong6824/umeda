import assert from 'node:assert/strict';

export default {
  name: 'provider-overview', entry: './fixture.tsx', viewport: { width: 1280, height: 900 },
  real: 'ProvidersSection navigation/detail, ProviderConnectionsOverview, model projection, account usage adapter, quota cards, translations and themes',
  notCovered: 'Live balances, OAuth credentials, persistence, external gateway execution telemetry, remote providers, full native settings shell',
  stubs: {
    'src/renderer/contexts/AuthContext': { partial: 'export const useAuth = () => ({ mode: "local", dataOwnerId: null });' },
    'src/renderer/hooks/useProviders': { partial: 'export const useProviders = () => ({ providers: window.providerOverviewFixture.providers, providerOrder: window.providerOverviewFixture.providers.map(p => p.id), ownerGeneration: 1, loading: false, refetch: async () => {} });' },
    'src/renderer/hooks/useCodexAuth': { partial: 'export const useCodexAuth = () => ({ state: { kind: "unauthenticated" }, refresh: async () => {}, logout: async () => {}, triggerLogin: async () => {} });' },
  },
  cases: {
    default: { about: 'Configured relationships with per-model route overrides, suspended connections and account balances', data: {} },
    narrow: { about: 'Long labels in a narrow desktop window', data: { long: true }, viewport: { width: 800, height: 700 } },
    empty: { about: 'Empty engine and account views', data: { empty: true } },
    error: { about: 'Failed account read does not become a zero balance', data: { error: true } },
  },
  async ready(page) {
    await page.locator('#settings-provider-overview').click();
  },
  async check(page, ui) {
    const overview = page.getByTestId('provider-connections-overview');
    await overview.waitFor();
    assert.ok(await overview.getByText(await ui.t('settings.providers.overview.configuredOnly')).isVisible());
    const stage = overview.getByTestId('provider-routing-stage');
    await stage.locator('.provider-routing-wires path').first().waitFor({ state: 'attached' });
    // Rendered geometry, not CSS literals: all engine selectors and the hub
    // must be in the first viewport, even when provider branches are long.
    const viewportHeight = await page.evaluate(() => window.innerHeight);
    const caption = await overview.getByText(await ui.t('settings.providers.overview.configuredOnly')).boundingBox();
    assert.ok(caption && caption.y >= 0 && caption.y + caption.height <= viewportHeight, 'Configuration scope must be visible before the graph');
    for (const node of await stage.locator('.provider-routing-origins [data-connection-node]').all()) {
      const box = await node.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= viewportHeight, 'Origin node must remain in the first viewport');
    }
    // Check the rendered curve, not its implementation: downstream paths may
    // not cross engine nodes and imply an extra execution hop on narrow screens.
    const downstreamAvoidsEngines = await stage.evaluate(stage => {
      const engines = Array.from(stage.querySelectorAll('[role="radio"]'), node => node.getBoundingClientRect());
      for (const path of stage.querySelectorAll('path[data-connection-branch]')) {
        const transform = path.getScreenCTM();
        if (!transform) return false;
        const length = path.getTotalLength();
        for (let distance = 0; distance <= length; distance += 2) {
          const point = path.getPointAtLength(distance).matrixTransform(transform);
          if (engines.some(box => point.x > box.left + 1 && point.x < box.right - 1 && point.y > box.top + 1 && point.y < box.bottom - 1)) return false;
        }
      }
      return true;
    });
    assert.ok(downstreamAvoidsEngines, 'Provider wires must not cross engine nodes');
    await ui.capture('connections');
    if (!ui.data.empty) {
      const model = overview.getByRole('button', { name: 'Model B', exact: true }).first();
      await model.focus();
      assert.ok(await stage.locator('.provider-routing-wires path.highlighted').count() > 1, 'Keyboard focus highlights the provider branch');
      await ui.capture('focused-connection');
    }
    await stage.locator('[data-connection-node="engine:codex"] svg').click();
    assert.equal(await overview.getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked'), 'true');
    await ui.capture('codex-connections');
    await overview.getByRole('tab', { name: await ui.t('settings.providers.overview.usage') }).click();
    if (ui.data.empty) {
      assert.ok(await overview.getByText(await ui.t('settings.providers.overview.empty')).isVisible());
    } else if (ui.data.error) {
      await overview.getByText(await ui.t('providerAccountUsage.error.network')).waitFor();
    } else {
      await overview.getByText(/42[.,]50/).waitFor();
      await overview.getByRole('button', { name: 'Claude · Preview' }).scrollIntoViewIfNeeded();
      await overview.getByText(await ui.t('quotaCard.remainingPercent', { percent: 65 }), { exact: true }).waitFor();
    }
    await ui.capture('usage');
    if (!ui.data.empty) {
      await overview.getByRole('tab', { name: await ui.t('settings.providers.overview.connections') }).click();
      await overview.getByRole('button', { name: 'Model B', exact: true }).first().click();
      await page.getByTestId('provider-connections-overview').waitFor({ state: 'detached' });
      assert.ok(await page.getByText('Model B', { exact: true }).first().isVisible());
      await ui.capture('original-detail');
    }
  },
};
