// Umeda runtime policy (2026-11-26 owner decision): Claude Code, Codex and Pi are never
// downloaded. Startup uses the installed program, else a previously verified copy, else it
// reports the runtime as missing so the splash can name it.
// Entry: agent-binaries index prepare / prefetch / peekNeedsDownload / listMissingRuntimes,
// and localRuntime.findLocalRuntime against a real temporary file tree.
// Minimal failing input: a packaged startup with no local program must not fetch a manifest
// or download. Tier: unit (real fs, fake network and Electron app).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userDataDir: '',
  isPackaged: true,
  local: new Map<string, string>(),
  fetchManifest: vi.fn(async () => null),
  download: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    get isPackaged() { return mocks.isPackaged; },
    getPath: () => mocks.userDataDir,
    getVersion: () => '0.0.0',
  },
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../../manifestService.js', () => ({
  getCachedManifest: () => null,
  fetchManifest: mocks.fetchManifest,
  getPlatformKey: () => 'darwin-arm64',
  getBaseUrl: () => 'https://cdn.test',
}));
vi.mock('../../downloader/index.js', () => ({
  download: mocks.download,
  createDownloader: () => mocks.download,
  DownloadError: class DownloadError extends Error {},
}));
vi.mock('../../logger', () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn() }) }));
vi.mock('../dev-fallback.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../dev-fallback.js')>()),
  findDevBinary: () => null,
}));
vi.mock('../localRuntime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../localRuntime.js')>();
  return { ...actual, findLocalRuntime: (kind: string) => mocks.local.get(kind) ?? null };
});

let tempRoot: string;
let binaries: typeof import('../index');
let localRuntime: typeof import('../localRuntime.js');

function writeExecutable(binaryPath: string, mode = 0o755): string {
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  fs.writeFileSync(binaryPath, '#!/bin/sh\n', { mode });
  return binaryPath;
}

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'umeda-runtime-policy-'));
  binaries = await import('../index');
  localRuntime = await vi.importActual<typeof import('../localRuntime.js')>('../localRuntime.js');
});
beforeEach(() => {
  mocks.userDataDir = path.join(tempRoot, `user-data-${Math.random().toString(36).slice(2)}`);
  mocks.isPackaged = true;
  mocks.local.clear();
  mocks.fetchManifest.mockClear();
  mocks.download.mockClear();
});
afterAll(() => { fs.rmSync(tempRoot, { recursive: true, force: true }); });

describe('packaged startup never downloads runtimes', () => {
  it('uses the installed program and reports a missing one without touching the network', async () => {
    mocks.local.set('claude-code', '/opt/homebrew/bin/claude');
    await expect(binaries.prepare('claude-code')).resolves.toEqual({
      ready: true, path: '/opt/homebrew/bin/claude', downloaded: false,
    });
    expect(binaries.getReadyBinaryPath('claude-code')).toBe('/opt/homebrew/bin/claude');
    for (const kind of ['codex', 'pi'] as const) {
      await expect(binaries.prepare(kind)).resolves.toEqual({
        ready: false, error: localRuntime.NOT_INSTALLED_ERROR, downloaded: false,
      });
    }
    expect(binaries.listMissingRuntimes(['claude-code', 'codex'])).toEqual(['codex']);
    await expect(binaries.peekNeedsDownload('codex')).resolves.toBe(false);
    await expect(binaries.prefetch('codex')).resolves.toBe(false);
    expect(mocks.fetchManifest).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('drops a remembered path once the program is uninstalled', async () => {
    mocks.local.set('codex', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex');
    await expect(binaries.prepare('codex')).resolves.toMatchObject({ ready: true });
    mocks.local.delete('codex');
    await expect(binaries.prepare('codex')).resolves.toMatchObject({ ready: false, error: 'not_installed' });
    expect(binaries.getReadyBinaryPath('codex')).toBeUndefined();
  });
});

describe('local runtime lookup order', () => {
  it('prefers the override, then common install locations, then a verified copy', () => {
    const home = path.join(tempRoot, 'home');
    const systemDir = path.join(tempRoot, 'system-bin');
    const options = { env: {}, platform: 'darwin' as const, home, systemDirs: [systemDir] };
    const userData = path.join(tempRoot, 'lookup-user-data');
    expect(localRuntime.findLocalRuntime('claude-code', userData, options)).toBeNull();

    const verifiedDir = path.join(userData, 'claude-code', '2.1.321');
    const verified = writeExecutable(path.join(verifiedDir, 'claude'));
    expect(localRuntime.findLocalRuntime('claude-code', userData, options)).toBeNull();
    fs.writeFileSync(path.join(verifiedDir, '.verified'), '');
    expect(localRuntime.findLocalRuntime('claude-code', userData, options)).toBe(verified);

    const system = writeExecutable(path.join(systemDir, 'claude'));
    expect(localRuntime.findLocalRuntime('claude-code', userData, options)).toBe(system);

    writeExecutable(path.join(home, '.local', 'bin', 'claude'), 0o644);
    expect(localRuntime.findLocalRuntime('claude-code', userData, options)).toBe(system);

    const override = writeExecutable(path.join(tempRoot, 'custom', 'claude'));
    expect(localRuntime.findLocalRuntime('claude-code', userData, {
      ...options, env: { UMEDA_CLAUDE_PATH: override },
    })).toBe(override);
  });
});
