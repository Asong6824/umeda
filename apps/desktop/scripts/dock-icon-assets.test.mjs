import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { build } from 'vite';
import rendererConfig from '../vite.renderer.config.ts';

// Production entry: Vite's renderer config + the real DockIconPicker imports.
// PR #9139 regression: Windows/Linux emitted 869,882 bytes of macOS-only PNGs.
// Existing appearance tests cover preferences, not the emitted build assets.
// Minimal failing input: build that entry for win32; tier: standard unit.
// Backslash input catches comparing Vite's resolved ID with the raw entry path.
// Entry normalization happens before Vite; native Windows resolution still needs CI.
// Measured standalone runtime: 451 ms (8 cases, macOS development machine).
const entry = fileURLToPath(
  new URL('../src/renderer/components/settings/DockIconPicker.tsx', import.meta.url),
);
const originalArgv = process.argv;

afterEach(() => {
  vi.unstubAllEnvs();
  process.argv = originalArgv;
});

async function emittedPngs(entryPath = entry) {
  const normalizedEntry = entryPath.replace(/\\/g, '/');
  const config = rendererConfig({ command: 'build', mode: 'production' });
  const result = await build({
    ...config,
    configFile: false,
    logLevel: 'silent',
    // PDF's post-build copy is unrelated and would write outside this in-memory build.
    plugins: config.plugins.filter((plugin) => plugin.name !== 'xdt-pdfjs-assets'),
    build: {
      ...config.build,
      write: false,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: normalizedEntry,
        // Keep the actual PNG imports on Vite's asset pipeline; unrelated React
        // and application imports need not be bundled for this packaging regression.
        // Vite resolves Windows entry IDs with forward slashes as well.
        external: (id) => id.replace(/\\/g, '/') !== normalizedEntry && !id.includes('.png'),
      },
    },
  });
  return result.output
    .filter((output) => output.type === 'asset' && path.extname(output.fileName) === '.png')
    .map((output) => output.fileName);
}

describe('Dock preview assets in renderer builds', () => {
  // Production assets: applyDockIcon reads icon-dock.png while the macOS bundle
  // reads icon.icns. The Umeda replacement missed the former, leaving the old
  // character in the dev Dock. Build-emission tests cannot catch pixel drift.
  // Minimal failure: a stale Dock PNG beside the updated ICNS; unit tier.
  it('shows the same default artwork in the development Dock and macOS bundle', async () => {
    const resources = new URL('../resources/', import.meta.url);
    const icns = await readFile(new URL('icon.icns', resources));
    let bundledPng;
    for (let offset = 8; offset < icns.length;) {
      const length = icns.readUInt32BE(offset + 4);
      if (icns.toString('ascii', offset, offset + 4) === 'ic09') {
        bundledPng = icns.subarray(offset + 8, offset + length);
        break;
      }
      offset += length;
    }
    expect(bundledPng, 'macOS 512px bundle artwork').toBeDefined();
    const decode = input => sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const dock = await decode(fileURLToPath(new URL('icon-dock.png', resources)));
    const bundled = await decode(bundledPng);
    expect(dock.info).toEqual(bundled.info);
    expect(dock.data.equals(bundled.data), 'default Dock artwork must not stay on the previous brand').toBe(true);
  });

  it('builds the real entry with Windows path separators', async () => {
    vi.stubEnv('ELECTRON_FORGE_PLATFORM', 'win32');
    expect(await emittedPngs(entry.replace(/\//g, '\\'))).toEqual([]);
  });

  it.each(['win32', 'linux'])('omits Dock PNGs for %s', async (platform) => {
    vi.stubEnv('ELECTRON_FORGE_PLATFORM', platform);
    expect(await emittedPngs()).toEqual([]);
  });

  it.each(['darwin', 'mas'])('keeps every Dock PNG for %s', async (platform) => {
    vi.stubEnv('ELECTRON_FORGE_PLATFORM', platform);
    expect(await emittedPngs()).toHaveLength(6);
  });

  it.each([['--platform', 'win32'], ['--platform=linux']])(
    'uses the Forge CLI target %s instead of the host platform',
    async (...args) => {
      vi.stubEnv('ELECTRON_FORGE_PLATFORM', '');
      process.argv = [...originalArgv.slice(0, 2), ...args];
      expect(await emittedPngs()).toEqual([]);
    },
  );

  it('gives the explicit environment target precedence over CLI arguments', async () => {
    vi.stubEnv('ELECTRON_FORGE_PLATFORM', 'darwin');
    process.argv = [...originalArgv.slice(0, 2), '--platform=win32'];
    expect(await emittedPngs()).toHaveLength(6);
  });
});
