/**
 * i18nBrandPlaceholder.test.ts —— {{appName}} 品牌插值的运行时断言。
 *
 * 品牌展示名收敛分两层校验:
 *  - 静态层:locale JSON 不得硬编码品牌名 → scripts/brand-terminology-guard.mjs
 *    (PR #767 建立的品牌治理 CI 入口,错拼检查与 locale 占位符检查同脚本);
 *  - 运行时层(本文件):i18next 的 interpolation.defaultVariables 真的把
 *    {{appName}} 注入为 APP_DISPLAY_NAME——静态扫描保证"写了占位符",这里保证
 *    "占位符渲染得出来"(defaultVariables 配置被误删时静态扫描不会红)。
 */
import { describe, it, expect } from 'vitest';

import { APP_DISPLAY_NAME, appDisplayText } from '@cindy/maker-shared/branding';
import { i18n } from '../i18n';

describe('locale 品牌名插值', () => {
  it('{{appName}} 由 defaultVariables 注入为应用展示名(端到端)', () => {
    // update.moveToApplications.message 是含 {{appName}} 的真实 key(main 迷你 i18n 也消费它)。
    const rendered = i18n.t('update.moveToApplications.message');
    expect(rendered).toContain(APP_DISPLAY_NAME);
    expect(rendered).not.toContain('{{appName}}');
  });

  // Unit: owner's screenshot showed leftover homepage copy. Prior coverage only
  // checked placeholders, not literal locale copy or caller-owned names.
  it('brands the loaded and lazy homepage copy without renaming interpolated user content', async () => {
    const originalLanguage = i18n.language;
    try {
      for (const language of ['en', 'zh-CN', 'ja']) {
        await i18n.changeLanguage(language);
        expect(i18n.t('newChat.homeSuggestions.sendFeedback.label')).toContain(APP_DISPLAY_NAME);
        expect(i18n.t('localAgent.messageSource', { name: 'Cindy' })).toContain('Cindy');
      }
    } finally {
      await i18n.changeLanguage(originalLanguage);
    }
  });

  // Unit: bundled prose changes, but service names and technical instructions
  // remain usable. A single raw locale leaf is the minimal failure input.
  it('preserves service identities, links, code and compatibility paths', () => {
    const protectedCopy = 'Cindy AI https://example.test/Cindy `Cindy` /Applications/Cindy.app C:\\Apps\\Cindy CindyGlobal feedback@cindy.app';
    expect(appDisplayText(`Open Cindy. ${protectedCopy}`)).toBe(`Open Umeda. ${protectedCopy}`);
  });
});
