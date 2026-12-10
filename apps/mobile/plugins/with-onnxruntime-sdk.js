const { withDangerousMod, withPodfile } = require('@expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

// Microsoft's public NuGet contains the same 1.30.0 iOS framework. The old CocoaPods
// download.onnxruntime.ai endpoint fails TLS; its CDN aliases and ObjC sources are unavailable.
// Keep this version in step with both native module dependency declarations.
const VERSION = '1.30.0';
const SPEC_FILE = 'CindyOnnxRuntimeSDK.podspec.json';
const BEGIN = '# cindy-onnxruntime-sdk begin';
const END = '# cindy-onnxruntime-sdk end';

function createSdkSpec() {
  return {
    name: 'CindyOnnxRuntimeSDK', version: VERSION,
    summary: 'Microsoft ONNX Runtime for the Cindy Apple native bridge',
    description: 'The official Microsoft iOS XCFramework from its public NuGet distribution.',
    authors: { 'ONNX Runtime': 'onnxruntime@microsoft.com' },
    license: { type: 'MIT', file: 'LICENSE' },
    homepage: 'https://onnxruntime.ai/',
    platforms: { ios: '15.1' },
    source: {
      http: `https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${VERSION}/microsoft.ml.onnxruntime.${VERSION}.nupkg`,
      type: 'zip',
      sha256: '30df119bd9164eaa187666d93147448fdd4a9a1a3caf83f1505daf7af2d1c5d2',
    },
    prepare_command: 'unzip -q runtimes/ios/native/onnxruntime.xcframework.zip\nmkdir -p Headers\ncp build/native/include/* Headers/',
    vendored_frameworks: 'onnxruntime.xcframework',
    source_files: ['Headers/onnxruntime_c_api.h', 'Headers/onnxruntime_ep_c_api.h', 'Headers/onnxruntime_error_code.h'],
    preserve_paths: ['Headers/**/*'],
    static_framework: true,
    weak_frameworks: ['CoreML'],
    frameworks: ['CoreFoundation', 'Foundation', 'Network', 'Security', 'SystemConfiguration', 'UIKit'],
    libraries: 'c++',
  };
}

function configurePodfile(contents) {
  const clean = contents.replace(new RegExp(`^[ \\t]*${BEGIN}[\\s\\S]*?${END}\\r?\\n?`, 'm'), '');
  // Preserve a developer's explicit SDK source override rather than duplicating it.
  if (/^[ \t]*pod\s+['"]CindyOnnxRuntimeSDK['"]/m.test(clean)) return clean;
  const target = /(^[ \t]*target\s+['"][^'"\r\n]+['"]\s+do\s*$)/m;
  if (!target.test(clean)) throw new Error('ONNX Runtime SDK: main Podfile target not found');
  return clean.replace(target, `$1\n  ${BEGIN}\n  pod 'CindyOnnxRuntimeSDK', :podspec => File.join(__dir__, '${SPEC_FILE}')\n  ${END}`);
}

function withOnnxruntimeSdk(config) {
  config = withDangerousMod(config, ['ios', async mod => {
    await fs.writeFile(path.join(mod.modRequest.platformProjectRoot, SPEC_FILE), `${JSON.stringify(createSdkSpec(), null, 2)}\n`);
    return mod;
  }]);
  return withPodfile(config, mod => {
    mod.modResults.contents = configurePodfile(mod.modResults.contents);
    return mod;
  });
}
module.exports = withOnnxruntimeSdk;
module.exports.createSdkSpec = createSdkSpec;
module.exports.configurePodfile = configurePodfile;
