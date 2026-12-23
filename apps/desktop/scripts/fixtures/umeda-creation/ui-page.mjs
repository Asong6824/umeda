export default {
  name: 'umeda-creation',
  entry: './fixture.tsx',
  viewport: { width: 1360, height: 900 },
  real: 'CreationRoute, CreationTemplatesView (KOS LiveMarkdownEditor), CreationAnalyticsView, CreationAnalyticsCharts, CreationWorkDetail, CreationSelect, both themes',
  notCovered: 'SQLite persistence, IPC trust, local file dialogs, live KOS vault snapshot loading and Agent MCP calls; storage/IPC are covered separately',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"creation-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={success:()=>{},error:()=>{}};',
  },
  cases: {
    default: { about: 'Works matrix with unified select filters and closable detail pane' },
    templates: { about: 'Document-first creation templates workspace with KOS LiveMarkdownEditor' },
    analytics: { about: 'Focused analytics view with trend/version bars, retention funnel tab, and review table' },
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
      await ui.capture('analytics-trend');
      await page.getByRole('radio', { name: await label('analytics.byVersion'), exact: true }).click();
      await ui.capture('analytics-version-bars');
      await page.getByRole('radio', { name: await label('analytics.chartTabFunnel'), exact: true }).click();
      await ui.capture('analytics-funnel');
    }
  },
};
