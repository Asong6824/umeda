import assert from 'node:assert/strict';
export default {
  name: 'umeda-workbench', entry: './fixture.tsx', viewport: { width: 1280, height: 900 },
  real: 'WorkbenchPage, scoped shared DashboardApp and grid, LibraryClient, read-only host adapter, WorkRoute details and both themes',
  notCovered: 'Real SQLite, cross-device delivery and native phone WebView; the native bridge has separate regression tests',
  stubs: { 'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"work-fixture",dataOwnerGeneration:1});', 'src/renderer/lib/toast': 'export const toast={error:()=>{}};' },
  cases: { default: { about: 'Ten cards, layout keyboard operations, persistence and opening the existing work detail' }, empty: { about: 'Empty work and knowledge, without fabricated counts or percentages' }, error: { about: 'Unavailable work data and offline library' } },
  async ready(page) { await page.locator('.dashboard-grid').waitFor(); },
  async check(page, ui) {
    assert.equal(await page.locator('.dashboard-grid>.dashboard-card').count(),10);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    // E2E / accessible data equivalence: the original hover-only map hid its
    // values from readers. One document and an empty catalog distinguish both states.
    const mapLabel = await page.getByRole('img').getAttribute('aria-label');
    if (ui.case === 'empty') {
      assert(mapLabel.includes('; '));
      if (ui.locale === 'zh-CN') assert(mapLabel.endsWith('这段时间没有文档修改。'));
    } else assert(/: 1(?:;|$)/.test(mapLabel));
    if (ui.case !== 'default') return;
    await page.locator('.dashboard-toolbar button[aria-pressed]').click();
    const grip = page.locator('.dashboard-schedule .dashboard-grip'), card = page.locator('.dashboard-schedule');
    const original = await card.getAttribute('style');
    await grip.focus(); await page.keyboard.press('ArrowRight');
    assert.notEqual(await card.getAttribute('style'),original);
    await ui.capture('layout-edit');
    await page.locator('.dashboard-layout-toolbar button').first().click();
    assert.equal(await card.getAttribute('style'),original);
    await page.locator('.dashboard-toolbar button[aria-pressed]').click();
    await page.locator('.dashboard-schedule .dashboard-rows button').filter({ hasText: 'Check that offline edits' }).click();
    await page.getByRole('heading', { name: 'Check that offline edits are retained', exact: true }).waitFor();
    await ui.capture('existing-work-detail');
  },
};
