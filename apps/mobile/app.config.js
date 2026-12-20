// Single Umeda Expo config (CN/Global/Dev multi-region distribution removed).
const appJson = require('./app.json');

module.exports = (context = {}) => {
  const baseConfig = context.config ?? appJson.expo;
  const { owner, updates, extra, ...base } = baseConfig;
  const { eas, xdtProductionEnv, cindy, ...localExtra } = extra ?? {};
  const { googleServicesFile, ...android } = base.android ?? {};
  const entitlements = { ...base.ios?.entitlements };
  delete entitlements['aps-environment'];
  delete entitlements['com.apple.developer.applesignin'];
  delete entitlements['com.apple.developer.usernotifications.communication'];
  const accountPlugins = new Set([
    'expo-apple-authentication',
    'expo-notifications',
    './plugins/with-communication-notifications',
  ]);
  return {
    ...base,
    name: 'Umeda',
    slug: 'umeda-mobile',
    scheme: 'umeda',
    ios: {
      ...base.ios,
      bundleIdentifier: 'app.umeda',
      usesAppleSignIn: false,
      entitlements,
    },
    android: {
      ...android,
      package: 'app.umeda',
    },
    updates: { enabled: false, checkAutomatically: 'NEVER' },
    plugins: [
      ...(base.plugins ?? []).filter(
        (plugin) => !accountPlugins.has(Array.isArray(plugin) ? plugin[0] : plugin),
      ),
      './plugins/with-standalone-ios',
    ],
    extra: { ...localExtra, cindy: { authRegion: 'global' } },
  };
};
