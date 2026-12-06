import assert from 'node:assert/strict';
export default {
  name: 'umeda-artwork', entry: './fixture.tsx', viewport: { width: 980, height: 700 },
  real: 'ThemeBrandLockup, LoginBrandStage, BotAvatar, BotPortraitPicker with shipping E3/profile assets and real Light/Dark theme service',
  notCovered: 'Authentication/handoff timing, native OS icons, persisted old media avatars, companion runtime, upload/HDR host and Mobile simulator',
  cases: { default: { about: 'E3 brand, 20/28/40/64px preset avatars and the nine-choice gallery' }, login: { about: 'Existing login composition with E3 replacing the character', viewport: { width: 1200, height: 800 } } },
  async check(page, ui) {
    if (ui.case === 'login') {
      const hero = page.getByTestId('login-brand-hero');
      await hero.waitFor();
      assert.ok(await hero.evaluate(el => el.complete && el.naturalWidth > 0));
      assert.equal(await hero.evaluate(el => getComputedStyle(el).maskImage), 'none');
      return;
    }
    await page.getByRole('button', { name: await ui.t('bots.profile.changeAvatar'), exact: true }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByRole('button').count(), 10);
    await ui.capture('gallery');
    const before = await page.getByTestId('selected-artwork').textContent();
    await dialog.getByRole('button', { name: await ui.t('bots.guided.portrait', { number: 5 }), exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.notEqual(await page.getByTestId('selected-artwork').textContent(), before);
    await ui.capture('selected-cat');
    for (const image of await page.locator('img').all()) assert.ok(await image.evaluate(el => el.complete && el.naturalWidth > 0));
  },
};
