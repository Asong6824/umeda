const fs = require('node:fs');
const path = require('node:path');
const { IOSConfig, withEntitlementsPlist } = require('@expo/config-plugins');

// Incremental prebuild merges the previous entitlements before applying config.
// Remove retired account/push capabilities there too; preserve App Groups for
// incoming shares and widgets. Local notifications still use the native module.
module.exports = function withStandaloneIos(config) {
  const filePath = 'UmedaDraftMessageIntent.swift';
  config = IOSConfig.XcodeProjectFile.withBuildSourceFile(config, {
    filePath,
    contents: fs.readFileSync(path.join(__dirname, 'umeda-shortcuts', filePath), 'utf8'),
    overwrite: true,
  });
  return withEntitlementsPlist(config, mod => {
    delete mod.modResults['aps-environment'];
    delete mod.modResults['com.apple.developer.applesignin'];
    delete mod.modResults['com.apple.developer.usernotifications.communication'];
    return mod;
  });
};
