import { SUPPORTED_LOCALES } from '../../../shared/locale';
import { defineSettings, type SettingsSearchModule } from './settingsSearchTypes';

export const languageSettings = defineSettings({
  language: {
    id: 'general.displayLanguage',
    tab: 'general',
    targetId: 'settings-language',
    fallbackTargetId: 'settings-search-target-general-language',
    titleKey: 'settings.language.label',
    descriptionKey: 'settings.language.hint',
    sectionKey: 'settings.language.title',
    options: (
      [
        'system',
        'en',
        ...SUPPORTED_LOCALES.filter((locale) => locale !== 'en'),
      ] as const
    ).map((value) => ({
      value,
      labelKey: `settings.language.options.${value}`,
    })),
  },
});

export default {
  id: 'language',
  order: 30,
  entries: Object.values(languageSettings),
} satisfies SettingsSearchModule;
