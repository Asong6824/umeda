export default {
  name: 'umeda-creation',
  entry: './fixture.tsx',
  viewport: { width: 1360, height: 900 },
  real: 'CreationRoute, CreationTemplatesView (KOS LiveMarkdownEditor), CreationAnalyticsView, CreationAnalyticsCharts, CreationWorkDetail, both themes',
  notCovered: 'SQLite persistence, IPC trust, local file dialogs, live KOS vault snapshot loading and Agent MCP calls; storage/IPC are covered separately',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"creation-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={success:()=>{},error:()=>{}};',
  },
  cases: {
    default: { about: 'Versioned creation templates with KOS LiveMarkdownEditor and live playback review' },
    analytics: { about: 'Template-linked playback analytics charts and episode review table' },
  },
  async ready(page) {
    await page.getByRole('heading', { level: 1 }).waitFor();
  },
  async check(page, ui) {
    const label = (key) => ui.t(`umedaCreation.${key}`);
    if (ui.case === 'default') {
      await page.getByRole('radio', { name: await label('tabs.templates'), exact: true }).click();
      await page.locator('.live-md-editor').waitFor();
      await ui.capture('templates-editor');
      return;
    }
    if (ui.case === 'analytics') {
      await page.getByRole('radio', { name: await label('tabs.analytics'), exact: true }).click();
      await page.getByRole('table').waitFor();
      await ui.capture('analytics-top');
      const scroller = page.locator('div.overflow-y-auto').first();
      await scroller.evaluate((node) => { node.scrollTop = 520; });
      await ui.capture('analytics-charts-table');
      await page.getByRole('radio', { name: await label('analytics.modeQuadrant'), exact: true }).click();
      await ui.capture('analytics-quadrant');
      await scroller.evaluate((node) => { node.scrollTop = node.scrollHeight; });
      await ui.capture('analytics-review-table');
    }
  },
};
