export default {
  name: 'umeda-creation',
  entry: './fixture.tsx',
  viewport: { width: 1360, height: 900 },
  real: 'CreationRoute, CreationTemplatesView (KOS LiveMarkdownEditor), CreationAnalyticsView, CreationAnalyticsCharts, CreationWorkDetail, CreationAssetsView, CreationSelect, CreationSeriesPicker, both themes',
  notCovered: 'SQLite persistence, IPC trust, local file dialogs, live KOS vault snapshot loading and Agent MCP calls; storage/IPC are covered separately',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"creation-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={success:()=>{},error:()=>{}};',
  },
  cases: {
    default: { about: 'Decluttered works matrix and flat lifecycle-ordered detail pane' },
    templates: { about: 'Document-first creation templates workspace with quiet active state' },
    analytics: { about: 'Kind-isolated analytics with unified episodes/versions toggle and retention funnel' },
    assets: { about: 'Searchable content assets library without ops clutter' },
  },
  async ready(page) {
    await page.getByRole('heading', { level: 1 }).waitFor();
  },
  async check(page, ui) {
    const label = (key) => ui.t(`umedaCreation.${key}`);
    if (ui.case === 'default') {
      await ui.capture('works-matrix');
      await page.getByText('复杂表格如何做到一眼可读').click();
      await page.getByRole('button', { name: await label('close'), exact: true }).waitFor();
      await ui.capture('works-detail-open');
      return;
    }
    if (ui.case === 'templates') {
      await page.getByRole('radio', { name: await label('tabs.templates'), exact: true }).click();
      await page.locator('.live-md-editor').waitFor();
      await ui.capture('templates-document');
      return;
    }
    if (ui.case === 'analytics') {
      await page.getByRole('radio', { name: await label('tabs.analytics'), exact: true }).click();
      await page.getByRole('table').waitFor();
      await page.getByRole('button', { name: await label('analytics.expandPlatforms') }).first().click();
      await ui.capture('analytics-trend');
      await page.getByRole('radio', { name: await label('analytics.chartTabGrowth'), exact: true }).click();
      await ui.capture('analytics-growth');
      await page.getByRole('radio', { name: await label('analytics.chartTabTrend'), exact: true }).click();
      await page.getByRole('radio', { name: await label('analytics.byVersion'), exact: true }).click();
      await ui.capture('analytics-version-bars');
      await page.getByRole('radio', { name: await label('analytics.chartTabFunnel'), exact: true }).click();
      await ui.capture('analytics-funnel');
      return;
    }
    if (ui.case === 'assets') {
      await page.getByRole('radio', { name: await label('tabs.assets'), exact: true }).click();
      await page.getByText('标准旁白音色（Sulafat）').waitFor();
      await ui.capture('assets-library');
    }
  },
};
