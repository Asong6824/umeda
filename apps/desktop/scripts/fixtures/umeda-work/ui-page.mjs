import assert from 'node:assert/strict';
export default {
  name: 'umeda-work',
  entry: './fixture.tsx',
  viewport: { width: 1180, height: 800 },
  real: 'WorkPage, standard form controls, live invalidation handling, translations and both themes',
  notCovered: 'SQLite, IPC trust, real Agent calls, old KOS migration and cross-device sync; storage/IPC are covered separately',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"work-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={error:()=>{}};',
  },
  cases: {
    conflict: { about: 'Saved local and shared versions, explicit conflict resolution' },
    default: { about: 'To-dos, project and goal details with progress editing' },
    empty: { about: 'Title-only creation without a forced goal/project hierarchy' },
    long: { about: 'Long task titles wrap without hiding actions' },
    imported: { about: 'Imported Markdown, hidden metadata, record details and related-object navigation' },
    timeline: { about: 'Actual-progress timeline: grouped to-dos, status bars, record dots and range switching' },
  },
  async ready(page) { await page.getByRole('button', { name: /./ }).first().waitFor(); },
  async check(page, ui) {
    const label = key => ui.t(`umedaWork.${key}`);
    if (ui.case === 'timeline') {
      await page.getByRole('radio', { name: await label('timeline.title'), exact: true }).click();
      await page.getByRole('button', { name: /Read a chapter/ }).waitFor();
      assert.equal(await page.getByRole('button', { name: /Set up the reading list/ }).count(), 0);
      // Regression for "the Gantt will not slide": the track has to be wider than the pane, open on today,
      // keep its label column pinned, and pan on a drag without opening the row the press landed on.
      const scroller = page.getByRole('region', { name: await label('timeline.title') }).locator('div.overflow-x-auto').first();
      const pane = await scroller.boundingBox();
      const row = page.getByRole('button', { name: /Read a chapter/ });
      const state = () => scroller.evaluate(node => ({ left: node.scrollLeft, client: node.clientWidth, width: node.scrollWidth }));
      const opened = await state();
      assert.ok(opened.width > opened.client + 1, `track must be wider than the pane: ${JSON.stringify(opened)}`);
      assert.ok(opened.left > 0, `timeline must have past history to the left: ${JSON.stringify(opened)}`);
      assert.ok(opened.width - (opened.left + opened.client) > 100, `timeline must allow panning past today into future dates: ${JSON.stringify(opened)}`);
      await ui.capture('timeline');
      // Verify dragging left slides further into future calendar dates.
      const before = await row.boundingBox();
      await page.mouse.move(pane.x + pane.width / 2, before.y + before.height / 2);
      await page.mouse.down();
      await page.mouse.move(pane.x + pane.width / 2 - 220, before.y + before.height / 2, { steps: 8 });
      await page.mouse.up();
      const futurePanned = await state();
      assert.ok(futurePanned.left > opened.left + 150, `dragging left must slide into future dates: ${JSON.stringify({ opened, futurePanned })}`);
      // Dragging right slides back toward earlier history while keeping the label column pinned.
      await page.mouse.move(pane.x + pane.width / 2, before.y + before.height / 2);
      await page.mouse.down();
      await page.mouse.move(pane.x + pane.width / 2 + 320, before.y + before.height / 2, { steps: 8 });
      await page.mouse.up();
      const panned = await state();
      assert.ok(panned.left < futurePanned.left - 200, `dragging right must slide the track left: ${JSON.stringify({ futurePanned, panned })}`);
      const after = await row.boundingBox();
      assert.ok(Math.abs(after.x - before.x) < 1, `label column must stay pinned: ${JSON.stringify({ before: before.x, after: after.x })}`);
      assert.equal(await page.getByRole('complementary', { name: await label('details') }).count(), 0, 'a drag must not open the row it started on');
      await ui.capture('timeline-panned');
      // Open the floating calendar & filter drawer on compact/14" viewports.
      await page.getByRole('button', { name: await label('timeline.calendarButton'), exact: true }).click();
      await page.getByRole('complementary', { name: await label('timeline.sidebarLabel') }).waitFor();
      await ui.capture('timeline-sidebar');
      await page.getByRole('button', { name: await label('timeline.collapseSidebar'), exact: true }).first().click();
      // Regression for "the date axis will not slide": the axis row sits outside the scroller so it can stay
      // pinned vertically, so a press or a trackpad swipe on it has to pan the same track.
      const axis = page.getByRole('region', { name: await label('timeline.title') }).locator('div.sticky.top-0.z-30 div.overflow-hidden').first();
      const axisBox = await axis.boundingBox();
      const axisStart = await state();
      await page.mouse.move(axisBox.x + axisBox.width / 2, axisBox.y + axisBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(axisBox.x + axisBox.width / 2 + 200, axisBox.y + axisBox.height / 2, { steps: 8 });
      await page.mouse.up();
      const axisDragged = await state();
      assert.ok(axisDragged.left < axisStart.left - 150, `dragging the date axis must slide the track: ${JSON.stringify({ axisStart, axisDragged })}`);
      await page.mouse.wheel(160, 0);
      const handle = await scroller.elementHandle();
      await page.waitForFunction(([node, left]) => node.scrollLeft > left + 100, [handle, axisDragged.left]);
      const axisWheeled = await state();
      assert.ok(axisWheeled.left > axisDragged.left + 100, `a horizontal swipe on the date axis must slide the track: ${JSON.stringify({ axisDragged, axisWheeled })}`);
      await ui.capture('timeline-axis-panned');
      // Switch to Day zoom for detailed weekday/weekend inspection, then Month zoom for full history.
      await page.getByRole('radio', { name: await label('timeline.scale.day'), exact: true }).click();
      await ui.capture('timeline-day');
      await page.getByRole('radio', { name: await label('timeline.scale.month'), exact: true }).click();
      await page.getByRole('button', { name: /Set up the reading list/ }).waitFor();
      await ui.capture('timeline-month');
      await page.getByRole('button', { name: /Read a chapter/ }).click();
      await page.getByRole('heading', { name: 'Read a chapter' }).waitFor();
      await ui.capture('timeline-detail');
      return;
    }
    if (ui.case === 'conflict') {
      await page.getByText('Offline progress update', { exact: true }).click();
      await page.getByText('Local draft', { exact: true }).waitFor();
      await page.getByText('Shared update', { exact: true }).waitFor();
      await ui.capture('sync-conflict');
      await page.getByRole('button', { name: await label('sync.useRemote'), exact: true }).click();
      await page.getByText(await label('sync.saved'), { exact: true }).waitFor();
      await ui.capture('sync-resolved');
    }
    if (ui.case !== 'empty') {
      await page.getByRole('radio', { name: await label('tabs.goal'), exact: true }).click();
      await page.getByRole('button', { name: /Build durable habits/ }).click();
      await page.getByRole('heading', { name: 'Build durable habits' }).waitFor();
      await ui.capture('goal');
      if (ui.case === 'imported') {
        const detail = page.getByRole('complementary', { name: await label('details') });
        await detail.locator('.cm-content').getByText('Outcomes').waitFor();
        assert.equal(await page.getByText(/allocation_weight/).count(), 0);
        await page.getByRole('button', { name: 'Reader delivered' }).click();
        const history = page.getByRole('dialog');
        await history.getByText('Readback matched').waitFor();
        await ui.capture('record-details');
        await history.getByRole('button', { name: 'Reading companion' }).click();
        await page.getByRole('heading', { name: 'Reading companion' }).waitFor();
        await ui.capture('related-project');
        await page.getByRole('radio', { name: await label('tabs.goal'), exact: true }).click();
        await page.getByRole('button', { name: /Build durable habits/ }).click();
      }
      const detail = page.getByRole('complementary', { name: await label('details') });
      // Edit Markdown directly in the embedded Obsidian-style live-preview editor (no modal, no form swap).
      const editor = detail.locator('.cm-content');
      await editor.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' (inline)');
      await detail.getByRole('button', { name: await label('save'), exact: true }).click();
      await detail.getByText(await label('inline.saved'), { exact: true }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0, 'editing directly on the detail pane must never open a modal dialog');
      // Update progress inline right on the detail pane.
      await detail.getByRole('button', { name: await label('inline.updateProgress'), exact: true }).click();
      await detail.getByLabel(await label('progress'), { exact: true }).fill('40');
      await detail.getByLabel(await label('note'), { exact: true }).fill('A second milestone completed with evidence.');
      await ui.capture('progress-form');
      await detail.getByRole('button', { name: await label('save'), exact: true }).click();
      await page.getByText('A second milestone completed with evidence.').first().waitFor();
      assert.equal(await page.getByRole('progressbar').getAttribute('value'), '40');
      await ui.capture('progress-saved');
    } else {
      await page.getByRole('button', { name: await ui.t('umedaWork.newItem', { kind: await label('kind.task') }), exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(await label('name'), { exact: true }).fill('One small thing');
      await ui.capture('title-only');
      await dialog.getByRole('button', { name: await label('save'), exact: true }).click();
      await page.getByRole('heading', { name: 'One small thing' }).waitFor();
    }
  },
};
