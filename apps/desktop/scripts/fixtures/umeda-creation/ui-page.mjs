export default {
  name: 'umeda-creation',
  entry: './fixture.tsx',
  viewport: { width: 1360, height: 900 },
  real: 'CreationRoute (two-space header), CreationTemplatesView (KOS LiveMarkdownEditor), CreationAnalyticsView, CreationAnalyticsCharts, CreationWorkDetail, CreationAssetsView, CreationBlogView list + editor, CreationStampsView list + editor, CreationSelect, CreationSeriesPicker, both themes',
  notCovered: 'SQLite persistence, IPC trust, local file dialogs, live KOS vault snapshot loading, blog/stamp publishing and real stamp images (network is blocked), Agent MCP calls; storage/IPC are covered separately',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"creation-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={success:()=>{},error:()=>{}};',
  },
  cases: {
    default: { about: 'Decluttered works matrix and flat lifecycle-ordered detail pane' },
    templates: { about: 'Document-first creation templates workspace with quiet active state' },
    analytics: { about: 'Kind-isolated analytics with unified episodes/versions toggle and retention funnel' },
    assets: { about: 'Searchable content assets library without ops clutter' },
    extreme: { about: 'Stress data: overlong mixed CJK/Latin titles, 0 and ~1.2B views, taken-down platforms, no slug/template, ungrouped work, off-device asset' },
    empty: { about: 'No works, templates or assets at all' },
    'site-articles': { about: 'Personal site blog list: overlong title, empty title (slug fallback), pinned, draft, pending, hidden, live' },
    'site-stamps': { about: 'Station stamps: no stamp images, duplicate station names, overlong name, placeholder dates' },
    'site-stamps-empty': { about: 'Station stamps before any import' },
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
      await page.getByRole('button', { name: await label('tabs.templates'), exact: true }).click();
      await page.locator('.live-md-editor').waitFor();
      await ui.capture('templates-document');
      return;
    }
    if (ui.case === 'analytics') {
      await page.getByRole('button', { name: await label('tabs.analytics'), exact: true }).click();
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
      await page.getByRole('button', { name: await label('tabs.assets'), exact: true }).click();
      await page.getByText('标准旁白音色（Sulafat）').waitFor();
      await ui.capture('assets-library');
      return;
    }
    if (ui.case === 'extreme') {
      await page.getByText('零播放的一期').waitFor();
      await ui.capture('works-extreme');
      await page.getByText('零播放的一期').click();
      await page.getByRole('button', { name: await label('close'), exact: true }).waitFor();
      await ui.capture('works-extreme-detail');
      await page.getByRole('button', { name: await label('close'), exact: true }).click();
      await page.getByRole('button', { name: await label('tabs.assets'), exact: true }).click();
      await page.getByText('Lo-fi 背景乐', { exact: false }).waitFor();
      await ui.capture('assets-extreme');
      return;
    }
    if (ui.case === 'empty') {
      await page.getByText(await label('empty.title')).waitFor();
      await ui.capture('works-empty');
      await page.getByRole('button', { name: await label('tabs.assets'), exact: true }).click();
      await page.getByText(await label('assets.empty')).waitFor();
      await ui.capture('assets-empty');
      await page.getByRole('radio', { name: await label('spaces.site'), exact: true }).click();
      await page.getByText('暂无博客文章').waitFor();
      await ui.capture('site-articles-empty');
      return;
    }
    if (ui.case.startsWith('site-')) {
      await page.getByRole('radio', { name: await label('spaces.site'), exact: true }).click();
      if (ui.case === 'site-articles') {
        await page.getByText('待发布：周末写完的一篇').waitFor();
        await ui.capture('site-articles');
        await page.getByRole('button', { name: await label('templates.moreActions'), exact: true }).first().click();
        await page.getByRole('menuitem', { name: await label('site.settings') }).waitFor();
        await ui.capture('site-articles-menu');
        await page.keyboard.press('Escape');
        return;
      }
      await page.getByRole('button', { name: await label('site.stamps'), exact: true }).click();
      if (ui.case === 'site-stamps') {
        await page.getByText('広島県 · JR福塩線').waitFor();
        await ui.capture('site-stamps');
        // Select the ultra-long station name to stress-test header truncation without button wrap.
        await page.getByText('南アルプスあぷとライン', { exact: false }).click();
        await ui.capture('site-stamps-long-name');
        await page.getByRole('button', { name: '更多筛选' }).click();
        await ui.capture('site-stamps-more-filters');
        // Switching sub-pages and back must not replay the last header action (create dialog).
        await page.getByRole('button', { name: await label('stamps.new') }).click();
        await page.getByRole('dialog').waitFor();
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'detached' });
        await page.getByRole('button', { name: await label('site.articles'), exact: true }).click();
        await page.getByRole('button', { name: await label('site.stamps'), exact: true }).click();
        await page.getByText('広島県 · JR福塩線').waitFor();
        if (await page.getByRole('dialog').count()) throw new Error('stamp create dialog replayed after remount');
        return;
      }
      await page.getByText('还没有车站印章').waitFor();
      await ui.capture('site-stamps-empty');
    }
  },
};
