import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Keep the real in-memory CloudVault body. Only its workerd/Node imports need
// browser equivalents for this isolated renderer fixture; no server code changes.
function browserCloudModule(name) {
  const url = new URL(`../../../../../packages/device-link-relay/cloudflare/${name}.ts`, import.meta.url);
  return readFileSync(url, 'utf8')
    .replace("import { readJson } from './requestJson';", readFileSync(new URL('requestJson.ts', url), 'utf8').replace(/^import .*;\n/gm, ''))
    .replace("import { Buffer } from 'node:buffer';", "import { Buffer } from 'buffer';")
    .replace("import { createHash, randomUUID } from 'node:crypto';", `import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
let fixtureUuid = 0;
const randomUUID = () => '00000000-0000-4000-8000-' + (++fixtureUuid).toString(16).padStart(12, '0');
const createHash = () => { const hash = sha256.create(); return { update(value) { hash.update(typeof value === 'string' ? new TextEncoder().encode(value) : value); return this; }, digest() { return bytesToHex(hash.digest()); } }; };`)
    .replace(/from '(\.[^']+)'/g, (_, specifier) => `from ${JSON.stringify('./' + path.relative(fileURLToPath(new URL('../../../', import.meta.url)), fileURLToPath(new URL(specifier, url))))}`);
}

// Integration regression: the 2026-12-06 owner screenshot shows a category row
// lowering just one book's action. Existing category checks exercised edits, not
// alignment. Minimal input: short/long titles and classified/unclassified neighbors.
// Measure the real BookshelfPage row geometry, not stylesheet or JSX literals.
async function assertBookAlignment(page) {
  const rows = await page.locator('.bookshelf-grid').evaluate(grid => {
    const result = {};
    for (const book of grid.querySelectorAll('.bookshelf-book')) {
      const row = Math.round(book.getBoundingClientRect().top);
      const top = selector => book.querySelector(selector).getBoundingClientRect().top;
      (result[row] ??= []).push({ author: top('.bookshelf-book-copy>span'), format: top('.bookshelf-book-meta'),
        // 格式与资料库名现在同处一行 `.bookshelf-book-meta`，第二个 span 才是资料库名。
        vault: book.querySelectorAll('.bookshelf-book-meta span')[1].getBoundingClientRect().top,
        action: top('.bookshelf-book-categories>button') });
    }
    return Object.values(result);
  });
  for (const row of rows.filter(items => items.length > 1)) for (const field of ['author', 'format', 'vault', 'action']) {
    const positions = row.map(book => book[field]);
    assert(Math.max(...positions) - Math.min(...positions) <= 1, `Books in one grid row must align their ${field}`);
  }
}
export default {
  name: 'umeda-bookshelf', entry: './fixture.tsx', viewport: { width: 1280, height: 900 },
  real: 'BookshelfPage, KosNavEntry, BookshelfApp, LibraryClient → LibraryService → synthetic CloudVault (browser hash/Buffer adapters), real PDF/EPUB readers, annotations and resource notes, native reading draft',
  notCovered: 'User library, native SQLite, real device synchronization, native Mobile WebView or model execution',
  stubs: {
    'src/renderer/contexts/AuthContext': 'export const useAuth=()=>({dataOwnerId:"bookshelf-fixture",dataOwnerGeneration:1});',
    'src/renderer/lib/toast': 'export const toast={error:()=>{}};',
    '../../packages/device-link-relay/cloudflare/vault': browserCloudModule('vault'),
  },
  cases: { categories: { about: 'Content tabs: multiple classification, create, rename, remove, keyboard and unclassified' }, default: { about: 'Synthetic PDF/EPUB books, reading marks, source-note retry and explicit Agent draft' }, 'cached-covers': { about: 'Unpinned local PDF/EPUB covers and an uncached book fallback' }, empty: { about: 'Empty library, with no invented book data' }, error: { about: 'Initial library read fails: offer retry, never claim an empty library' }, narrow: { about: 'Books and long titles at phone content width', viewport: { width: 580, height: 820 } } },
  async ready(page) {
    await page.locator('.bookshelf-header').waitFor();
    await page.waitForFunction(() => (document.querySelectorAll('.bookshelf-book').length === 3 || document.querySelector('.bookshelf-empty')) && !document.querySelector('.bookshelf-scroll>.empty'));
    const scenario = await page.evaluate(() => window.__uiPage.ctx.case);
    if (scenario === 'default') await page.locator('.bookshelf-cover.has-cover').waitFor();
    if (scenario === 'cached-covers' || scenario === 'categories') await page.waitForFunction(() => document.querySelectorAll('.bookshelf-cover.has-cover').length === 2);
  },
  async check(page, ui) {
    const pageLabel = ui.locale.startsWith('zh') ? '第 1 页' : 'Page 1';
    if (ui.case === 'empty') { assert.equal(await page.locator('.bookshelf-book').count(), 0); return; }
    if (ui.case === 'error') { await page.locator('.bookshelf-empty[role=alert] button').waitFor(); assert.equal(await page.locator('.bookshelf-book').count(), 0); return; }
    assert.equal(await page.locator('.bookshelf-book').count(), 3);
    await assertBookAlignment(page);
    if (ui.case === 'categories') {
      // Test value (integration): production BookshelfPage → LibraryClient →
      // LibraryService. The owner's screenshot exposed grid expansion and equal
      // actions; old coverage never checked cancellation or unknown write receipts.
      // Minimal failures: one toggled membership + Escape; create + Cancel; one
      // deferred/lost RPC reply. Assert visible draft, persistence and focus, not CSS text.
      const tab = name => page.getByRole('tab').filter({ has: page.locator('span', { hasText: new RegExp('^' + name + '$') }) });
      const label = key => ({ new: ui.locale.startsWith('zh') ? '新建分类' : 'New Category', manage: ui.locale.startsWith('zh') ? '管理分类' : 'Manage Category' })[key];
      const editor = page.locator('.bookshelf-category-editor'), save = editor.locator('button[type=submit]');
      const cancel = editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '取消' : 'Cancel', exact: true });
      const opener = page.locator('.bookshelf-book-categories>button');
      const insideViewport = async () => {
        const bounds = await editor.boundingBox(), viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
        assert(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1);
      };
      const insideBody = async control => {
        // Read both rectangles in one frame: a ResizeObserver may re-anchor the
        // editor between two separate Playwright calls when an error arrives.
        assert(await control.evaluate(node => {
          const bounds = node.getBoundingClientRect(), body = node.closest('.bookshelf-category-body').getBoundingClientRect();
          return bounds.top >= body.top && bounds.bottom <= body.bottom + 1;
        }), 'Editor help and recovery must be visible above the footer');
      };
      await tab('AI').click(); assert.equal(await page.locator('.bookshelf-book').count(), 1);
      await page.getByRole('button', { name: label('manage'), exact: true }).click();
      const name = page.locator('.bookshelf-category-form input'); await name.fill('AI and agents');
      await page.locator('.bookshelf-category-form button[type=submit]').click(); await page.locator('.bookshelf-category-form').waitFor({ state: 'hidden' });
      await tab('AI and agents').waitFor();
      const gridBefore = await page.locator('.bookshelf-grid').boundingBox();
      await opener.click(); assert(await save.isDisabled()); await insideViewport();
      assert.deepEqual(await page.locator('.bookshelf-grid').boundingBox(), gridBefore);
      const searchCategories = editor.getByRole('textbox', { name: ui.locale.startsWith('zh') ? '搜索分类' : 'Search categories', exact: true });
      await searchCategories.fill('no such category'); assert.equal(await editor.getByRole('checkbox').count(), 0); assert(await save.isDisabled());
      await searchCategories.fill('');
      const papers = page.getByRole('checkbox', { name: 'Research papers', exact: true }); assert(await papers.isChecked());
      await papers.uncheck(); assert(await save.isEnabled());
      await page.keyboard.press('Escape'); await editor.waitFor({ state: 'hidden' });
      assert(await opener.evaluate(button => button === document.activeElement));
      await opener.click(); assert(await papers.isChecked()); assert(await save.isDisabled());
      // Esc while an IME candidate is active must not discard the draft.
      await editor.dispatchEvent('compositionstart'); await page.keyboard.press('Escape'); assert(await editor.isVisible()); await editor.dispatchEvent('compositionend');
      await papers.uncheck();
      assert(!(await papers.isChecked())); await ui.capture('multi-category-book');
      await page.evaluate(() => { window.__bookshelfFixture.mode = 'hold'; });
      const editsBefore = await page.evaluate(() => window.__bookshelfFixture.edits);
      await save.click(); await page.waitForFunction(() => !!window.__bookshelfFixture.release);
      assert(await save.isDisabled()); assert(await cancel.isDisabled()); await page.keyboard.press('Escape'); assert(await editor.isVisible());
      await ui.capture('saving-categories');
      await page.evaluate(() => { window.__bookshelfFixture.release(); window.__bookshelfFixture.release = null; });
      await editor.waitFor({ state: 'hidden' }); assert.equal(await page.evaluate(() => window.__bookshelfFixture.edits), editsBefore + 1);
      await page.getByRole('tab').first().click();
      await assertBookAlignment(page); await ui.capture('aligned-book-details');
      const book = page.locator('.bookshelf-book').filter({ hasText: 'Portable reading' });
      await book.locator('.bookshelf-book-categories>button').click();
      await editor.getByRole('button', { name: label('new'), exact: true }).click();
      const localName = editor.locator('.bookshelf-category-create-form input');
      assert(await localName.evaluate(input => input === document.activeElement));
      await localName.fill('Reading queue'); await insideBody(editor.locator('.bookshelf-category-create-form p')); await ui.capture('create-category-in-editor');
      await editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '创建' : 'Create', exact: true }).click();
      const queue = editor.getByRole('checkbox', { name: 'Reading queue', exact: true }); await queue.waitFor(); assert(await queue.isChecked());
      assert(await editor.getByRole('button', { name: label('new'), exact: true }).evaluate(button => button === document.activeElement));
      await insideViewport(); await ui.capture('created-category-draft');
      await cancel.click(); await editor.waitFor({ state: 'hidden' });
      await tab('Reading queue').click(); assert.equal(await page.locator('.bookshelf-book').count(), 0);
      await page.getByRole('tab').first().click(); await book.locator('.bookshelf-book-categories>button').click();
      assert(!(await queue.isChecked())); await queue.check();
      // A rejected edit keeps the draft. Re-read permits an explicit retry.
      await page.evaluate(() => { window.__bookshelfFixture.mode = 'reject'; }); await save.click();
      await editor.getByRole('alert').waitFor(); assert(await queue.isChecked()); assert(await save.isDisabled()); await insideBody(editor.getByRole('alert').getByRole('button')); await ui.capture('classification-error');
      await editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '重新读取' : 'Read again', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.bookshelf-category-editor button[type=submit]')?.disabled);
      await page.evaluate(() => { window.__bookshelfFixture.mode = 'lost'; }); await save.click(); await editor.getByRole('alert').waitFor();
      await editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '重新读取' : 'Read again', exact: true }).click();
      await editor.waitFor({ state: 'hidden' });
      await tab('Reading queue').click(); assert.equal(await page.locator('.bookshelf-book').count(), 1);
      await ui.capture('custom-category');
      // A created Tab with a lost receipt is recovered by stable ID, not duplicated.
      await book.locator('.bookshelf-book-categories>button').click();
      await editor.getByRole('button', { name: label('new'), exact: true }).click(); await localName.fill('Receipt recovery');
      await page.evaluate(() => { window.__bookshelfFixture.mode = 'lost'; });
      await editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '创建' : 'Create', exact: true }).click();
      await editor.getByRole('alert').waitFor(); await ui.capture('creation-receipt-error');
      await editor.getByRole('button', { name: ui.locale.startsWith('zh') ? '重新读取' : 'Read again', exact: true }).click();
      const recovered = editor.getByRole('checkbox', { name: 'Receipt recovery', exact: true }); await page.waitForFunction(() => !document.querySelector('.bookshelf-category-options input')?.disabled);
      assert(await recovered.isChecked()); await cancel.click(); await editor.waitFor({ state: 'hidden' });
      assert.equal(await tab('Receipt recovery').count(), 1);
      await page.getByRole('button', { name: label('manage'), exact: true }).click();
      const remove = page.getByRole('button', { name: ui.locale.startsWith('zh') ? '移除分类' : 'Remove Category', exact: true });
      await remove.click(); await ui.capture('remove-category-confirmation'); await remove.click();
      await page.locator('.bookshelf-category-form').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.bookshelf-book').count(), 3); assert.equal(await tab('Reading queue').count(), 0);
      await page.getByRole('tab').nth(1).click(); assert.equal(await page.locator('.bookshelf-book').count(), 1);
      await ui.capture('unclassified');
      await page.getByRole('tab').first().focus(); await page.keyboard.press('ArrowRight');
      assert(await page.getByRole('tab').nth(1).evaluate(button => button === document.activeElement));
      return;
    }
    if (ui.case === 'cached-covers') {
      assert.equal(await page.locator('.bookshelf-cover.has-cover').count(), 2);
      assert.equal(await page.locator('.bookshelf-cover-title').count(), 1);
      assert.equal(await page.locator('.bookshelf-book small').count(), 0);
      assert(await page.locator('.bookshelf-cover.has-cover img').evaluate(image => image.complete && image.naturalWidth > 0));
      await ui.capture('local-covers');
      return;
    }
    const search = page.locator('.bookshelf-search input'); await search.fill('Continuous reading');
    assert.equal(await page.locator('.bookshelf-book').count(), 1);
    await page.locator('.bookshelf-open').click();
    await page.locator('.reader-document iframe').waitFor();
    await page.locator('.reader-document iframe').contentFrame().getByText('Highlight this EPUB sentence and keep the note.').waitFor();
    // Regression: light text on an iframe's default white canvas in Dark mode.
    // Assert the actual rendered document, not the adapter's stylesheet text.
    const hostTheme = await page.locator('.bookshelf-shell').evaluate(shell => ({ background: getComputedStyle(shell).backgroundColor, color: getComputedStyle(shell).color }));
    const pageTheme = await page.locator('.reader-document iframe').contentFrame().locator('body').evaluate(body => ({ background: getComputedStyle(body).backgroundColor, canvas: getComputedStyle(body.ownerDocument.documentElement).backgroundColor, color: getComputedStyle(body).color }));
    assert.equal(pageTheme.background, hostTheme.background);
    assert.equal(pageTheme.canvas, hostTheme.background);
    assert.equal(pageTheme.color, hostTheme.color);
    await ui.capture('epub-reader');
    await page.locator('.reader-header .reader-actions .icon-button').click();
    await search.fill('Portable reading');
    assert.equal(await page.locator('.bookshelf-book').count(), 1);
    await page.locator('.bookshelf-open').click();
    await page.locator('.kos-reader-pdf-page canvas').waitFor();
    await ui.capture('pdf-reader');
    if (ui.case === 'narrow') {
      await page.locator('.kos-reader-pdf-text-layer span').first().waitFor();
      await page.locator('.kos-reader-pdf-text-layer').evaluate(layer => { const range = document.createRange(); range.selectNodeContents(layer); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
      await page.locator('.selection-toolbar').waitFor();
      await ui.capture('selected-passage');
      await page.locator('.annotation-input>button').nth(4).click();
      await page.locator('.reader-toolbar button').nth(2).click();
      await page.locator('.annotation').waitFor();
      assert.equal(await page.locator('.annotation').count(), 1);
      assert.equal(await page.locator('.annotation small').textContent(), pageLabel);
      await ui.capture('new-mark');
      await page.locator('.annotation-actions button').first().click();
      await page.waitForFunction(() => !document.querySelector('.annotation-actions button')?.disabled);
      await page.locator('.source-location').click();
      await page.locator('.resource-entry').waitFor();
      assert((await page.locator('.resource-entry small').textContent()).includes(pageLabel));
      await ui.capture('resource-note');
      await page.locator('.reader-header>.icon-button').click();
      await page.locator('.kos-reader-pdf-page canvas').waitFor();
      await page.locator('.reader-header>.icon-button').click();
      assert.equal(await search.inputValue(), 'Portable reading');
      assert.equal(await page.locator('.bookshelf-book').count(), 1);
      return;
    }
    await page.locator('.reader-toolbar button').nth(2).click();
    await page.locator('.annotation').waitFor();
    assert.equal(await page.locator('.annotation small').textContent(), pageLabel);
    await ui.capture('reading-marks');
    const save = page.locator('.annotation-actions button').first(); await save.click(); await page.waitForFunction(() => !document.querySelector('.annotation-actions button')?.disabled);
    await save.click(); await page.waitForFunction(() => !document.querySelector('.annotation-actions button')?.disabled);
    await page.locator('.source-location').click();
    await page.locator('.resource-entry').waitFor(); assert.equal(await page.locator('.resource-entry').count(), 1);
    assert((await page.locator('.resource-entry small').textContent()).includes(pageLabel));
    await ui.capture('resource-note');
    await page.locator('.resource-entry-actions button').first().click();
    await page.locator('.kos-reader-pdf-page canvas').waitFor();
    await page.locator('.source-location').click();
    await page.locator('.resource-entry').waitFor();
    await page.locator('.resource-entry input[type=checkbox]').check();
    await page.locator('.resource-split button[type=button]').click();
    await page.locator('.fixture-reading-draft').waitFor();
    const noteDraft = await page.locator('.fixture-reading-draft pre').textContent();
    assert(noteDraft.includes('资料笔记选段')); assert(noteDraft.includes('blocks:')); assert(noteDraft.includes('主人整理'));
    await ui.capture('resource-note-draft');
    await page.locator('.fixture-reading-draft button').click();
    await page.locator('.bookshelf-open').filter({ hasText: 'Portable reading' }).click();
    await page.locator('.kos-reader-pdf-page canvas').waitFor();
    await page.locator('.reader-toolbar button').nth(2).click();
    await page.locator('.annotation-actions .reader-agent-action').click();
    await page.locator('.fixture-reading-draft').waitFor();
    const draft = await page.locator('.fixture-reading-draft pre').textContent();
    assert(draft.includes('Highlight this sentence')); assert(draft.includes('page:1')); assert(draft.includes('generated_by: ai'));
    await ui.capture('explicit-reading-draft');
  },
};
