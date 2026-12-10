import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

// Production entry/output: configurePodfile emits the main target's real SDK source declaration.
// Bug: fresh native install stopped at the retired ONNX TLS/404 endpoints.
// Gap: nativeAppConfig tests do not execute Podfile mods; native smoke verifies SDK inference.
// Minimum input: a generated main target; also protect repeat prebuild and an explicit source override.
// Tier: unit (string transformation, no disk/network/process); timing is recorded with this repair.
const require = createRequire(import.meta.url);
const { configurePodfile } = require('../../plugins/with-onnxruntime-sdk.js') as {
  configurePodfile(contents: string): string;
};

describe('ONNX native SDK Podfile configuration', () => {
  it('configures the main target and retains existing dependencies', () => {
    const source = "platform :ios, '16.4'\ntarget 'Umeda' do\n  use_expo_modules!\n  pod 'ExistingSdk'\nend\n";
    const configured = configurePodfile(source);
    expect(configured.indexOf("pod 'CindyOnnxRuntimeSDK'")).toBeGreaterThan(configured.indexOf("target 'Umeda' do"));
    expect(configured).toContain("File.join(__dir__, 'CindyOnnxRuntimeSDK.podspec.json')");
    expect(configured).toContain("  pod 'ExistingSdk'\nend\n");
    expect(configurePodfile(configured)).toBe(configured);
  });

  it('preserves an explicit SDK source override', () => {
    const source = "target 'Cindy' do\n  pod 'CindyOnnxRuntimeSDK', :path => '../local-sdk'\nend\n";
    expect(configurePodfile(source)).toBe(source);
  });

  it('does not mistake a commented SDK declaration for an active override', () => {
    const source = "target 'Cindy' do\n  # pod 'CindyOnnxRuntimeSDK', :path => '../local-sdk'\nend\n";
    expect(configurePodfile(source)).toContain("pod 'CindyOnnxRuntimeSDK', :podspec =>");
  });

  it('rejects a project without a main target instead of silently producing an unusable build', () => {
    expect(() => configurePodfile("platform :ios, '16.4'\n")).toThrow('main Podfile target not found');
  });
});
