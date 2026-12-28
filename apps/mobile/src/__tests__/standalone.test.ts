/**
 * Unit: personal standalone build, unlike explicit legacy builds exercised by apiClient/sessionLinks.
 * A separate file isolates the module-level build flag without resetting modules.
 * Minimal failures: a generated task link opens the account app, or a request with an
 * account token reaches an official/retired endpoint. Verify actual URLs and network output.
 * Single-file wall time: 1.40s on macOS.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('@/config/standalone', () => ({ UMEDA_STANDALONE: true, UMEDA_LOCAL_OWNER: 'local-v1' }));
vi.mock('expo-crypto', () => ({ getRandomBytes: () => new Uint8Array(32) }));
vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
const shortcutFiles = vi.hoisted(() => new Map<string, { payload: string; timestamp: number }>());
vi.mock('expo-file-system', () => {
  class File {
    constructor(readonly name: string) {}
    get uri() { return this.name; }
    get exists() { return shortcutFiles.has(this.name); }
    get size() { return shortcutFiles.get(this.name)?.payload.length ?? 0; }
    get lastModified() { return shortcutFiles.get(this.name)?.timestamp; }
    textSync() { return shortcutFiles.get(this.name)!.payload; }
    delete() { shortcutFiles.delete(this.name); }
  }
  return {
    File,
    Paths: { cache: '' },
    Directory: class {
      create() {}
      list() { return [...shortcutFiles.keys()].map(name => new File(name)); }
      watch() { return { remove() {} }; }
    },
  };
});
const storage = vi.hoisted(() => new Map<string, string>());
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {
  getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
} }));
vi.mock('@/auth/secureStorage', () => ({ getSecureItem: vi.fn(), setSecureItem: vi.fn(), deleteSecureItem: vi.fn() }));
import { AUTH_REGION, APP_SCHEME } from '@/config/env';
import { apiFetchRaw } from '@/api/client';
import { currentSelfHostedRelayFrameAuth } from '@/device-link/selfHostedRelayFrameAuth';
import { configureStandaloneRelay } from '@/device-link/selfHostedRelay';
import { getSecureItem } from '@/auth/secureStorage';
import { getMobileAuthOwner, setMobileAuthOwner } from '@/auth/authOwnerGeneration';
import { __testing, selfHostedRelayAuthorizationFor, setActiveSelfHostedRelay } from '@/device-link/selfHostedRelayRouting';
import { buildMobileSessionDeepLink, parseSessionDeepLinkUrl, parseProjectDeepLinkUrl } from '@/session/sessionLinks';
import { watchUmedaShortcutDrafts } from '@/session/umedaShortcutDraftInbox';
import { consumeIncomingShareBatch, getShortcutRunBatch, incomingShareText, selectIncomingShareDestination, shortcutRunDestination, useIncomingShareBatch } from '@/session/incomingShare';

afterEach(() => { setMobileAuthOwner(null); storage.clear(); __testing.reset(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Unit: first personal install and existing paired install must both start without
// QR/pairing or keychain access. The earlier transport test only installed an in-memory route.
it.each(['preset', 'existing'] as const)('restores a public URL from %s without loading old secrets', async source => {
  setMobileAuthOwner('local-v1', 'global');
  if (source === 'preset') vi.stubEnv('EXPO_PUBLIC_UMEDA_RELAY_URL', 'https://preset.example.invalid');
  else {
    vi.stubEnv('EXPO_PUBLIC_UMEDA_RELAY_URL', '');
    storage.set('cindy.mobile.self-hosted-relay.v2.' + getMobileAuthOwner().accountKey,
      JSON.stringify({ baseUrl: 'https://existing.example.invalid', name: 'Existing', relayId: 'r' }));
  }
  await configureStandaloneRelay('phone');
  expect(selfHostedRelayAuthorizationFor(`https://${source === 'preset' ? 'preset' : 'existing'}.example.invalid`))
    .toEqual({ kind: 'open', deviceId: 'phone' });
  expect(getSecureItem).not.toHaveBeenCalled();
  expect(currentSelfHostedRelayFrameAuth()).toBeNull();
});

// Unit: a fresh Xcode/Release build without EXPO_PUBLIC_UMEDA_RELAY_URL in local .env and
// empty device storage must fall back to config/endpoint.global.json's deviceLinkApiBaseUrl
// instead of leaving every standalone feature disabled (route === null).
it('falls back to the bundled global endpoint manifest when neither env nor storage sets a relay URL', async () => {
  setMobileAuthOwner('local-v1', 'global');
  vi.stubEnv('EXPO_PUBLIC_UMEDA_RELAY_URL', '');
  await configureStandaloneRelay('phone');
  expect(selfHostedRelayAuthorizationFor('https://umeda.asong.one'))
    .toEqual({ kind: 'open', deviceId: 'phone' });
  expect(getSecureItem).not.toHaveBeenCalled();
  expect(currentSelfHostedRelayFrameAuth()).toBeNull();
});

// Unit: the explicit personal no-auth route sends no credentials and needs no signer.
// Existing signed-route coverage could not distinguish a null credential from a broken install.
it('uses the configured public relay without credentials, signatures or certificate fetches', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ devices: [] }));
  vi.stubGlobal('fetch', fetch);
  setActiveSelfHostedRelay({ relayId: 'umeda', name: 'Umeda', baseUrl: 'https://relay.example.invalid',
    authMode: 'none', deviceId: 'phone', credential: null, signing: null });
  expect(currentSelfHostedRelayFrameAuth()).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  await expect(apiFetchRaw('/api/device-link/devices', {
    baseUrl: 'https://relay.example.invalid', token: 'fake-account-token',
    headers: { Authorization: 'fake-obsolete-credential' },
  })).resolves.toEqual({ devices: [] });
  const headers = fetch.mock.calls[0]![1].headers;
  expect(headers).not.toHaveProperty('Authorization');
  expect(headers['x-umeda-device-id']).toBe('phone');
});

it('opens standalone task links in its own app and still recognizes desktop task links', () => {
  const link = buildMobileSessionDeepLink('task/1', { deviceId: 'desktop' });
  expect(link).toBe('umeda://session/task%2F1?device=desktop');
  const target = { sessionId: 'task/1', deviceId: 'desktop', messageClientId: null };
  expect(parseSessionDeepLinkUrl(link)).toEqual(target);
  expect(parseSessionDeepLinkUrl(link.replace('umeda:', 'cindy:'))).toEqual(target);
  expect(parseProjectDeepLinkUrl('umeda://project/%2Frepo')).toEqual({ workingDir: '/repo' });
  expect(AUTH_REGION).toBe('global');
  expect(APP_SCHEME).toBe('umeda');
});

// Unit: drafts from both installed action versions must open without a bound task.
// The newest protected file reaches the live chooser once and is removed on acknowledgement.
it.each([1, 2, 3])('stages a version %s recording for a fresh destination choice', version => {
  setMobileAuthOwner('local-v1');
  const file = '12345678-1234-1234-1234-123456789abc.json';
  const older = '12345678-1234-1234-1234-123456789abe.json';
  const text = '运行测试';
  const time = Date.now();
  shortcutFiles.set(older, { payload: JSON.stringify({ version: 2, text: '较早的听写' }), timestamp: time - 1 });
  shortcutFiles.set(file, {
    payload: JSON.stringify({ version, text, ...(version === 1 ? { link: 'umeda://session/old?device=old' } : {}) }),
    timestamp: time,
  });
  const reportError = vi.fn();
  const watcher = watchUmedaShortcutDrafts(reportError);
  try {
    const batch = useIncomingShareBatch()!;
    expect(batch.source).toBe(version === 3 ? 'shortcut-run' : 'shortcut');
    expect(batch.destination).toBeUndefined();
    expect(batch.id).not.toContain(text);
    expect(incomingShareText(batch.payloads)).toBe(text);
    expect(shortcutFiles.has(file)).toBe(true);
    expect(shortcutFiles.has(older)).toBe(false);
    expect(getShortcutRunBatch(batch.id, 'mac')).toBeNull();
    const destination = shortcutRunDestination('mac');
    expect(selectIncomingShareDestination(batch.id, destination)).toBe(true);
    watcher.refresh();
    expect(useIncomingShareBatch()?.destination).toBe(destination);
    expect(getShortcutRunBatch(batch.id, 'other-mac')).toBeNull();
    expect(getShortcutRunBatch(batch.id, 'mac')?.sessionId ?? null).toBe(version === 3 ? file.slice(0, -5) : null);
    expect(consumeIncomingShareBatch(batch.id)).toBe(true);
    watcher.refresh();
    expect(useIncomingShareBatch()).toBeNull();
    expect(shortcutFiles.has(file)).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  } finally {
    watcher.remove();
    shortcutFiles.clear();
  }
});

it('refuses official requests before networking even when an account token is supplied', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(apiFetchRaw('/api/device-link/devices', {
    baseUrl: 'https://official.example.invalid', token: 'fake-account-token',
  })).rejects.toMatchObject({ code: 'LOCAL_MODE' });
  expect(fetch).not.toHaveBeenCalled();
});

it('uses only the current relay credential and refuses requests after its route is retired', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ devices: [] }));
  vi.stubGlobal('fetch', fetch);
  setActiveSelfHostedRelay({ relayId: 'relay', name: 'Test relay', baseUrl: 'https://relay.example.invalid',
    credential: 'fake-relay-credential', signing: null });
  const options = { baseUrl: 'https://relay.example.invalid', token: 'fake-account-token' };
  await expect(apiFetchRaw('/api/device-link/devices', options)).resolves.toEqual({ devices: [] });
  expect(fetch.mock.calls[0]![1].headers.Authorization).toBe('CindyRelay fake-relay-credential');
  setActiveSelfHostedRelay(null);
  await expect(apiFetchRaw('/api/device-link/devices', options)).rejects.toMatchObject({ code: 'RELAY_CREDENTIAL_UNAVAILABLE' });
  expect(fetch).toHaveBeenCalledOnce();
});

// Unit: iOS clean prebuild previously picked up a stale Cindy icon.png and dropped dark mode.
// Existing config tests did not resolve Expo's icon config or compare shipped mobile icon pixels
// against the authoritative Umeda sea otter masters. Minimal failing input: stale icon.png or
// missing ios.icon.dark in resolved app.config.js.
it('resolves opaque light and dark Umeda sea otter icons matching the repository masters', async () => {
  const mobileRoot = path.resolve(import.meta.dirname, '../..');
  const repoRoot = path.resolve(mobileRoot, '../..');
  const req = createRequire(import.meta.url);
  const sharp = req('sharp') as typeof import('sharp')['default'];
  const buildConfig = req(path.join(mobileRoot, 'app.config.js')) as () => Record<string, unknown>;
  const { getIcons } = req('@expo/prebuild-config/build/plugins/icons/withIosIcons') as {
    getIcons: (config: Record<string, unknown>) => { light?: string; dark?: string } | string | null;
  };

  const config = buildConfig();
  const iosIcons = getIcons(config);
  expect(iosIcons).toEqual({
    light: './assets/icon.png',
    dark: './assets/icon-dark.png',
  });

  const artworkDir = path.join(repoRoot, 'apps', 'desktop', 'resources', 'umeda-artwork');
  for (const [assetRel, masterFile, bg] of [
    ['assets/icon.png', 'variants/christmas-hat/master-light.png', '#EFE9DC'],
    ['assets/icon-dark.png', 'variants/christmas-hat/master-dark.png', '#1B1917'],
  ] as const) {
    const assetPath = path.join(mobileRoot, assetRel);
    const meta = await sharp(assetPath).metadata();
    expect(meta.width).toBe(1024);
    expect(meta.height).toBe(1024);
    expect(meta.hasAlpha).toBe(false);

    const [actual, expected] = await Promise.all([
      sharp(assetPath).removeAlpha().raw().toBuffer(),
      sharp(path.join(artworkDir, masterFile))
        .resize(1024, 1024, { fit: 'cover' })
        .flatten({ background: bg })
        .removeAlpha()
        .raw()
        .toBuffer(),
    ]);
    expect(actual.equals(expected), `${assetRel} must stay synced with ${masterFile}`).toBe(true);
  }

  // Android adaptive layers, web favicon, and in-app update sheet icon must also decode cleanly
  // without regressing to legacy Cindy red artwork.
  const androidMeta = await sharp(path.join(mobileRoot, 'assets', 'android-icon-foreground.png')).metadata();
  const monoMeta = await sharp(path.join(mobileRoot, 'assets', 'android-icon-monochrome.png')).metadata();
  const faviconMeta = await sharp(path.join(mobileRoot, 'assets', 'favicon.png')).metadata();
  const updateIcon = await sharp(path.join(mobileRoot, 'assets', 'update', 'app-icon.jpg'))
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect([androidMeta.width, androidMeta.height]).toEqual([512, 512]);
  expect([monoMeta.width, monoMeta.height]).toEqual([512, 512]);
  expect([faviconMeta.width, faviconMeta.height]).toEqual([48, 48]);
  expect([updateIcon.info.width, updateIcon.info.height]).toEqual([144, 144]);
  // Top-left corner of the light sea otter icon is warm cotton linen, not legacy Cindy red (#F70121).
  const [r, g, b] = [updateIcon.data[0]!, updateIcon.data[1]!, updateIcon.data[2]!];
  expect(r).toBeGreaterThan(200);
  expect(g).toBeGreaterThan(200);
  expect(b).toBeGreaterThan(180);
});
