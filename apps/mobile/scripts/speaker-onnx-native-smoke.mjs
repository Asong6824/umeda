// Native integration tier; use a downloaded official package, never a user model/profile.
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';

if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch))
  throw new Error('Apple native SDK smoke requires macOS arm64/x64');
const require = createRequire(import.meta.url);
const { createSdkSpec } = require('../plugins/with-onnxruntime-sdk.js');
const spec = createSdkSpec();
const arg = process.argv.indexOf('--nupkg');
if (arg < 0 || !process.argv[arg + 1]) throw new Error(`Pass --nupkg <official package downloaded from ${spec.source.http}>`);
const nupkg = resolve(process.argv[arg + 1]);
if (createHash('sha256').update(readFileSync(nupkg)).digest('hex') !== spec.source.sha256)
  throw new Error('Official SDK package checksum mismatch');
const output = mkdtempSync(join(tmpdir(), 'cindy-onnx-native-'));
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const moduleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../modules/cindy-speaker-onnx');
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.error?.code})`);
};
run('unzip', ['-q', nupkg, 'build/native/include/*', `runtimes/osx-${arch}/native/*`, '-d', output]);
// NuGet's loader resolves the unversioned filename; a native linker uses the dylib's install name.
symlinkSync('libonnxruntime.dylib', join(output, `runtimes/osx-${arch}/native/libonnxruntime.1.dylib`));
const binary = join(output, 'native-smoke');
const compileStarted = performance.now();
run('xcrun', ['clang++', '-std=c++17', '-fobjc-arc', '-fexceptions',
  join(moduleRoot, 'ios/CindySpeakerOnnxRuntime.mm'), join(dirname(fileURLToPath(import.meta.url)), 'speaker-onnx-native-smoke.mm'),
  '-I', join(moduleRoot, 'ios'), '-I', join(output, 'build/native/include'),
  '-L', join(output, `runtimes/osx-${arch}/native`), '-lonnxruntime', '-framework', 'Foundation',
  `-Wl,-rpath,${join(output, `runtimes/osx-${arch}/native`)}`, '-o', binary]);
const compileMs = performance.now() - compileStarted;
const started = performance.now();
run(binary, [join(output, 'identity.onnx'), spec.version]);
console.log(JSON.stringify({ ok: true, sdkVersion: spec.version, compileMs: Math.round(compileMs), runMs: Math.round(performance.now() - started) }));
