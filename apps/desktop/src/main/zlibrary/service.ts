/**
 * Z-Library 业务编排：登录态、搜索、书单、配额、下载入库、镜像健康探测、
 * 无感故障转移、用户自定义镜像、独立 Proxy 与远端清单同步。
 *
 * 入口只有两个——书架里的图形界面与 Agent 的 helper 工具——都走这里同一套校验与回执。
 * 没有「手动下载再导入」的路径：下载完成即写入托管资料库，由既有同步传播到其他设备。
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { isVaultId, VAULT_FILE_MAX_BYTES } from '@umeda/device-link';
import {
  isBuiltInMirror,
  isBuiltInOrigin,
  parseAllowedOrigin,
  parseManifestUrl,
  parseMirrorOrigin,
  parseProxyUrl,
  UPSTREAM_DOMAIN_POLICY_URL,
  ZLIBRARY_DEFAULT_ORIGIN,
  ZLIBRARY_MIRRORS,
  type ZlibraryDomainPolicy,
} from './domains';
import { createZlibraryConfigStore, type ZlibraryConfig } from './config';
import {
  createZlibraryClient,
  fetchRemoteDomainList,
  probeOrigin,
  verifyMirrorOrigin,
  ZlibraryError,
  type ZlibraryBook,
  type ZlibraryCredentials,
  type ZlibraryFetch,
  type ZlibraryProbe,
} from './client';
import { createZlibrarySessionStore, ZlibrarySessionError, type ZlibrarySession } from './session';
import { downloadToFile } from './download';
import { importIntoVault, safeBookName } from './import';
import { managedVaultRoot } from '../vault-sync/managed';
import type { VaultConfiguration, VaultSyncConfiguration } from '../vault-sync/service';

export type ZlibraryRequest =
  | { operation: 'status' }
  | { operation: 'connect'; apply?: boolean; refresh_remote?: boolean }
  | { operation: 'probe'; origins?: string[] }
  | { operation: 'origin'; origin: string }
  | { operation: 'add_mirror'; origin: string; verify_only?: boolean }
  | { operation: 'remove_mirror'; origin: string }
  | { operation: 'set_proxy'; proxy_url: string }
  | { operation: 'sync_mirrors'; manifest_url?: string }
  | { operation: 'login'; email: string; password: string; origin?: string }
  | { operation: 'logout' }
  | { operation: 'search'; query: string; page?: number; limit?: number; exact?: boolean; yearFrom?: number; yearTo?: number; languages?: string[]; extensions?: string[]; order?: string }
  | { operation: 'feed'; kind: 'recommended' | 'most-popular' | 'saved' | 'downloaded'; page?: number }
  | { operation: 'quota' }
  | { operation: 'download'; id: string; hash: string; vault_id?: string };

export interface ZlibraryDiscoveredMirror {
  origin: string;
  ms: number;
  source: 'eapi' | 'upstream';
}

const REMOTE_MANIFEST_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_DISCOVERY_PROBES = 8;
const MAX_UPSTREAM_DISCOVERY_PROBES = 12;

const BOOK_FIELDS = (book: ZlibraryBook) => ({
  book_id: book.id, hash: book.hash, title: book.title, author: book.author, year: book.year,
  publisher: book.publisher, language: book.language, format: book.extension, size: book.size,
  isbn: book.isbn, description: book.description,
});

function publicProbe(probe: ZlibraryProbe) {
  return {
    origin: probe.origin,
    ...(probe.finalOrigin && probe.finalOrigin !== probe.origin ? { final_origin: probe.finalOrigin } : {}),
    reachable: probe.reachable,
    status: probe.status,
    ms: probe.ms,
    detail: probe.detail,
    ...(probe.httpStatus ? { http_status: probe.httpStatus } : {}),
  };
}

export function createZlibraryService(options: {
  userData: string;
  baseUrl: string;
  fetch: ZlibraryFetch;
  isCurrent: () => boolean;
  afterImport?: () => void;
  /** 可选覆盖上游域名列表地址，便于测试注入。 */
  upstreamPolicyUrl?: string;
  /** 可选时钟注入，便于测试远端清单缓存过期。 */
  now?: () => number;
}) {
  const store = createZlibrarySessionStore(options.userData);
  const configStore = createZlibraryConfigStore(options.userData);
  const stagingRoot = path.join(options.userData, 'zlibrary', 'staging');
  const upstreamPolicyUrl = options.upstreamPolicyUrl ?? UPSTREAM_DOMAIN_POLICY_URL;
  const now = options.now ?? (() => Date.now());
  let downloading = false;
  const current = () => { if (!options.isCurrent()) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'scope changed'); };

  const policyOf = (config: ZlibraryConfig): ZlibraryDomainPolicy => ({
    userMirrors: config.userMirrors,
    remoteMirrors: config.remoteMirrors,
  });

  const activeMirrors = (config: ZlibraryConfig): string[] => {
    const out: string[] = [];
    for (const origin of [...config.userMirrors, ...config.remoteMirrors, ...ZLIBRARY_MIRRORS]) {
      if (!out.includes(origin)) out.push(origin);
    }
    return out;
  };

  const managedVaults = async (): Promise<VaultConfiguration[]> => {
    let config: VaultSyncConfiguration;
    try { config = JSON.parse(await fs.readFile(path.join(options.userData, 'vault-sync.json'), 'utf8')) as VaultSyncConfiguration; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
    if (config.version !== 1 || !Array.isArray(config.vaults)) return [];
    return config.vaults.filter(vault => vault && isVaultId(vault.id) && typeof vault.directory === 'string'
      && vault.managed === true && path.resolve(vault.directory) === managedVaultRoot(options.userData, options.baseUrl, vault.id));
  };

  const loadState = async () => {
    current();
    const config = await configStore.read();
    const policy = policyOf(config);
    const saved = await store.read(policy);
    return { config, policy, saved };
  };

  const requireSession = async () => {
    const state = await loadState();
    if (!state.saved) throw new ZlibraryError('ZLIB_AUTH_REQUIRED');
    return { config: state.config, policy: state.policy, saved: state.saved };
  };

  const clientFor = (origin: string, policy: ZlibraryDomainPolicy) =>
    createZlibraryClient(origin, options.fetch, { policy });

  const preferredOrigin = async (policy: ZlibraryDomainPolicy) =>
    (await store.readOrigin(policy)) ?? ZLIBRARY_DEFAULT_ORIGIN;

  const probeList = async (origins: readonly string[], policy: ZlibraryDomainPolicy): Promise<ZlibraryProbe[]> => {
    if (origins.length <= 20) {
      return await Promise.all(origins.map(origin => probeOrigin(origin, options.fetch, { policy })));
    }
    const results: ZlibraryProbe[] = new Array(origins.length);
    let next = 0;
    const worker = async () => {
      for (;;) {
        const index = next++;
        if (index >= origins.length) return;
        results[index] = await probeOrigin(origins[index], options.fetch, { policy });
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    return results;
  };

  const effectiveOrigin = (probe: ZlibraryProbe): string => probe.finalOrigin ?? probe.origin;

  const rankedOrigins = (results: ZlibraryProbe[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of results.filter(entry => entry.reachable).sort((a, b) => a.ms - b.ms)) {
      const origin = effectiveOrigin(item);
      if (!seen.has(origin)) { seen.add(origin); out.push(origin); }
    }
    return out;
  };

  /** 只有「连不上」与「被这个镜像的浏览器验证拦住」才换镜像；账号密码或会话被拒绝绝不换镜像重试。 */
  const mirrorFailure = (error: unknown) =>
    error instanceof ZlibraryError && ['ZLIB_TIMEOUT', 'ZLIB_UNAVAILABLE', 'ZLIB_BOT_PROTECTION'].includes(error.code);

  /** 内置官方镜像共享同一套账号后端，彼此间切换可以保留会话；涉及自定义或远端清单镜像时必须重新登录。 */
  const canKeepSession = (fromOrigin: string, toOrigin: string): boolean =>
    fromOrigin === toOrigin || (isBuiltInOrigin(fromOrigin) && isBuiltInOrigin(toOrigin));

  const switchOrigin = async (target: string, saved: ZlibrarySession | null, policy: ZlibraryDomainPolicy) => {
    if (saved && canKeepSession(saved.origin, target)) {
      const changed = saved.origin !== target;
      if (changed) await store.save(target, saved.credentials, policy);
      await store.saveOrigin(target, policy);
      return { logged_in: true, relogin_required: false, switched: changed };
    }
    if (saved) await store.clear();
    await store.saveOrigin(target, policy);
    return { logged_in: false, relogin_required: !!saved, switched: true };
  };

  const probeDiscoveredCandidates = async (
    candidates: string[],
    known: Set<string>,
    source: 'eapi' | 'upstream',
    limit: number,
  ): Promise<ZlibraryDiscoveredMirror[]> => {
    const fresh: string[] = [];
    for (const item of candidates) {
      const origin = parseMirrorOrigin(item);
      if (!origin || known.has(origin) || fresh.includes(origin)) continue;
      fresh.push(origin);
      if (fresh.length >= limit) break;
    }
    if (!fresh.length) return [];
    const probes = await Promise.all(fresh.map(origin => probeOrigin(origin, options.fetch, { exactHostOnly: true })));
    return probes
      .filter(item => item.reachable)
      .sort((a, b) => a.ms - b.ms)
      .map(item => ({ origin: item.origin, ms: item.ms, source }));
  };

  const discoverFromProbeResults = async (
    results: ZlibraryProbe[],
    known: Set<string>,
  ): Promise<ZlibraryDiscoveredMirror[]> => {
    const advertised: string[] = [];
    for (const probe of results) {
      if (!probe.reachable || !probe.advertisedDomains?.length) continue;
      for (const domain of probe.advertisedDomains) {
        if (!advertised.includes(domain)) advertised.push(domain);
      }
    }
    return await probeDiscoveredCandidates(advertised, known, 'eapi', MAX_DISCOVERY_PROBES);
  };

  const maybeRefreshRemoteManifest = async (
    config: ZlibraryConfig,
    force: boolean,
  ): Promise<{ config: ZlibraryConfig; error?: string }> => {
    if (!config.manifestUrl) return { config };
    const stale = !config.remoteMirrors.length || (now() - config.remoteMirrorsUpdatedAt) >= REMOTE_MANIFEST_TTL_MS;
    if (!force && !stale) return { config };
    try {
      const domains = await fetchRemoteDomainList(config.manifestUrl, options.fetch);
      const updated = await configStore.save({
        ...config,
        remoteMirrors: domains,
        remoteMirrorsUpdatedAt: now(),
      });
      return { config: updated };
    } catch (error) {
      return {
        config,
        error: error instanceof ZlibraryError ? (error.detail || error.code) : 'manifest_failed',
      };
    }
  };

  /**
   * 已登录请求遇到镜像故障时，仅在内置官方镜像池内自动探测并无感切到最快可用官方镜像重试一次。
   * 自定义镜像与远端清单镜像绝不静默把凭据转发给其他域名。
   */
  const withBuiltInFailover = async <T>(
    saved: ZlibrarySession,
    policy: ZlibraryDomainPolicy,
    runOnOrigin: (origin: string) => Promise<T>,
  ): Promise<{ value: T; origin: string; switched: boolean }> => {
    try {
      return { value: await runOnOrigin(saved.origin), origin: saved.origin, switched: false };
    } catch (error) {
      if (!mirrorFailure(error) || !isBuiltInOrigin(saved.origin)) throw error;
      const results = await probeList(ZLIBRARY_MIRRORS, policy);
      const candidates = rankedOrigins(results)
        .filter(candidate => candidate !== saved.origin && isBuiltInOrigin(candidate))
        .slice(0, 2);
      for (const candidate of candidates) {
        try {
          const value = await runOnOrigin(candidate);
          current();
          await store.save(candidate, saved.credentials, policy);
          await store.saveOrigin(candidate, policy);
          return { value, origin: candidate, switched: true };
        } catch (retryError) {
          if (!mirrorFailure(retryError)) throw retryError;
        }
      }
      throw error;
    }
  };

  return {
    async call(request: ZlibraryRequest): Promise<Record<string, unknown>> {
      if (!request || typeof request !== 'object' || typeof request.operation !== 'string') {
        throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'request');
      }

      if (request.operation === 'status') {
        const { config, policy, saved } = await loadState();
        const origin = saved?.origin ?? (await preferredOrigin(policy));
        return {
          logged_in: !!saved,
          origin,
          mirrors: activeMirrors(config),
          built_in_mirrors: [...ZLIBRARY_MIRRORS],
          user_mirrors: [...config.userMirrors],
          remote_mirrors: [...config.remoteMirrors],
          proxy_url: config.proxyUrl,
          manifest_url: config.manifestUrl,
          remote_updated_at: config.remoteMirrorsUpdatedAt,
          library_available: (await managedVaults()).length > 0,
        };
      }

      if (request.operation === 'connect') {
        current();
        const initialConfig = await configStore.read();
        const refreshed = await maybeRefreshRemoteManifest(initialConfig, !!request.refresh_remote);
        const config = refreshed.config;
        const policy = policyOf(config);
        const saved = await store.read(policy);
        const previous = saved?.origin ?? (await preferredOrigin(policy));
        const mirrors = activeMirrors(config);
        const results = await probeList(mirrors, policy);
        const ranked = rankedOrigins(results);
        const fastest = ranked[0] ?? null;
        const known = new Set(mirrors);

        let discovered = await discoverFromProbeResults(results, known);
        // 全部已知镜像都不可达且未自建远端清单时，检查上游列表是否有新域名，无凭据探活后供用户一键信任。
        if (!fastest && !config.manifestUrl) {
          try {
            const upstream = await fetchRemoteDomainList(upstreamPolicyUrl, options.fetch);
            const fromUpstream = await probeDiscoveredCandidates(upstream, known, 'upstream', MAX_UPSTREAM_DISCOVERY_PROBES);
            discovered = [...discovered, ...fromUpstream];
          } catch {
            // 上游拉取失败不影响返回当前探针结论。
          }
        }

        const extra = {
          user_mirrors: [...config.userMirrors],
          remote_mirrors: [...config.remoteMirrors],
          proxy_url: config.proxyUrl,
          manifest_url: config.manifestUrl,
          remote_updated_at: config.remoteMirrorsUpdatedAt,
          ...(refreshed.error ? { remote_sync_error: refreshed.error } : {}),
          discovered,
          results: results.map(publicProbe),
        };

        if (!fastest) {
          if (request.apply) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'no reachable mirror');
          return { reachable: false, origin: previous, previous, logged_in: !!saved, fastest: null, ...extra };
        }

        if (request.apply) {
          const outcome = await switchOrigin(fastest, saved, policy);
          return {
            reachable: true,
            origin: fastest,
            previous,
            logged_in: outcome.logged_in,
            relogin_required: outcome.relogin_required,
            fastest,
            switched: previous !== fastest,
            ...extra,
          };
        }

        // 未登录时自动挑最快可用镜像；已登录时若当前镜像仍健康则不动，仅当当前内置镜像失联时无感切到最快可用内置镜像。
        if (!saved) {
          await store.saveOrigin(fastest, policy);
          return {
            reachable: true,
            origin: fastest,
            previous,
            logged_in: false,
            fastest,
            switched: previous !== fastest,
            origin_reachable: true,
            ...extra,
          };
        }

        const currentProbe = results.find(item => item.origin === saved.origin || item.finalOrigin === saved.origin);
        const currentReachable = !!currentProbe?.reachable;
        if (!currentReachable && isBuiltInOrigin(saved.origin)) {
          const fastestBuiltIn = ranked.find(candidate => isBuiltInOrigin(candidate)) ?? null;
          if (fastestBuiltIn) {
            await store.save(fastestBuiltIn, saved.credentials, policy);
            await store.saveOrigin(fastestBuiltIn, policy);
            return {
              reachable: true,
              origin: fastestBuiltIn,
              previous,
              logged_in: true,
              relogin_required: false,
              fastest,
              switched: true,
              origin_reachable: true,
              ...extra,
            };
          }
        }
        return {
          reachable: true,
          origin: saved.origin,
          previous,
          logged_in: true,
          fastest,
          switched: false,
          origin_reachable: currentReachable,
          ...extra,
        };
      }

      if (request.operation === 'origin') {
        const { policy, saved } = await loadState();
        const origin = parseAllowedOrigin(request.origin, policy);
        if (!origin) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        const outcome = await switchOrigin(origin, saved, policy);
        return {
          origin,
          logged_in: outcome.logged_in,
          relogin_required: outcome.relogin_required,
          switched: outcome.switched,
        };
      }

      if (request.operation === 'probe') {
        const { config, policy } = await loadState();
        const mirrors = activeMirrors(config);
        const requested = Array.isArray(request.origins) && request.origins.length ? request.origins : mirrors;
        const origins = [...new Set(requested.map(item => parseAllowedOrigin(item, policy)).filter((origin): origin is string => !!origin))].slice(0, 64);
        if (!origins.length) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        const results = await probeList(origins, policy);
        const discovered = await discoverFromProbeResults(results, new Set(mirrors));
        return { results: results.map(publicProbe), discovered };
      }

      if (request.operation === 'add_mirror') {
        current();
        const origin = parseMirrorOrigin(request.origin);
        if (!origin) throw new ZlibraryError('ZLIB_INVALID_MIRROR');
        if (isBuiltInMirror(origin)) throw new ZlibraryError('ZLIB_MIRROR_ALREADY_BUILTIN');
        const probe = await verifyMirrorOrigin(origin, options.fetch);
        current();
        if (request.verify_only) {
          return { verified: true, origin, ms: probe.ms };
        }
        const updated = await configStore.update(cfg => ({
          ...cfg,
          userMirrors: cfg.userMirrors.includes(origin) ? cfg.userMirrors : [...cfg.userMirrors, origin],
        }));
        return { added: true, origin, ms: probe.ms, user_mirrors: [...updated.userMirrors] };
      }

      if (request.operation === 'remove_mirror') {
        const { config, policy, saved } = await loadState();
        const origin = parseMirrorOrigin(request.origin);
        if (!origin || !config.userMirrors.includes(origin)) {
          throw new ZlibraryError('ZLIB_INVALID_MIRROR');
        }
        const updated = await configStore.save({
          ...config,
          userMirrors: config.userMirrors.filter(item => item !== origin),
        });
        const nextPolicy = policyOf(updated);
        let loggedIn = !!saved;
        if (saved && saved.origin === origin && !parseAllowedOrigin(origin, nextPolicy)) {
          await store.clear();
          loggedIn = false;
        }
        const savedOrigin = await store.readOrigin(policy);
        if (savedOrigin === origin && !parseAllowedOrigin(origin, nextPolicy)) {
          await store.saveOrigin(ZLIBRARY_DEFAULT_ORIGIN, nextPolicy);
        }
        return {
          removed: true,
          origin,
          logged_in: loggedIn,
          user_mirrors: [...updated.userMirrors],
          origin_now: (loggedIn ? saved?.origin : await preferredOrigin(nextPolicy)) ?? ZLIBRARY_DEFAULT_ORIGIN,
        };
      }

      if (request.operation === 'set_proxy') {
        current();
        const raw = typeof request.proxy_url === 'string' ? request.proxy_url.trim() : '';
        const normalized = raw ? parseProxyUrl(raw) : '';
        if (raw && !normalized) throw new ZlibraryError('ZLIB_INVALID_PROXY');
        const updated = await configStore.update(cfg => ({ ...cfg, proxyUrl: normalized ?? '' }));
        return { proxy_url: updated.proxyUrl };
      }

      if (request.operation === 'sync_mirrors') {
        current();
        const currentConfig = await configStore.read();
        if (request.manifest_url !== undefined) {
          const raw = typeof request.manifest_url === 'string' ? request.manifest_url.trim() : '';
          if (!raw) {
            const cleared = await configStore.save({
              ...currentConfig,
              manifestUrl: '',
              remoteMirrors: [],
              remoteMirrorsUpdatedAt: 0,
            });
            const nextPolicy = policyOf(cleared);
            const saved = await store.read(policyOf(currentConfig));
            let loggedIn = !!saved;
            if (saved && !parseAllowedOrigin(saved.origin, nextPolicy)) {
              await store.clear();
              loggedIn = false;
            }
            return { manifest_url: '', remote_mirrors: [], remote_updated_at: 0, logged_in: loggedIn, discovered: [] };
          }
          const manifestUrl = parseManifestUrl(raw);
          if (!manifestUrl) throw new ZlibraryError('ZLIB_INVALID_MANIFEST');
          const domains = await fetchRemoteDomainList(manifestUrl, options.fetch);
          current();
          const updated = await configStore.save({
            ...currentConfig,
            manifestUrl,
            remoteMirrors: domains,
            remoteMirrorsUpdatedAt: now(),
          });
          const nextPolicy = policyOf(updated);
          const results = await probeList(activeMirrors(updated), nextPolicy);
          const discovered = await discoverFromProbeResults(results, new Set(activeMirrors(updated)));
          return {
            manifest_url: updated.manifestUrl,
            remote_mirrors: [...updated.remoteMirrors],
            remote_updated_at: updated.remoteMirrorsUpdatedAt,
            results: results.map(publicProbe),
            discovered,
          };
        }

        if (currentConfig.manifestUrl) {
          const domains = await fetchRemoteDomainList(currentConfig.manifestUrl, options.fetch);
          current();
          const updated = await configStore.save({
            ...currentConfig,
            remoteMirrors: domains,
            remoteMirrorsUpdatedAt: now(),
          });
          const nextPolicy = policyOf(updated);
          const results = await probeList(activeMirrors(updated), nextPolicy);
          const discovered = await discoverFromProbeResults(results, new Set(activeMirrors(updated)));
          return {
            manifest_url: updated.manifestUrl,
            remote_mirrors: [...updated.remoteMirrors],
            remote_updated_at: updated.remoteMirrorsUpdatedAt,
            results: results.map(publicProbe),
            discovered,
          };
        }

        // 未配置自建远端清单时：无凭据检查上游 heartleo/zlib 列表，探活新增域名供一键信任。
        const upstream = await fetchRemoteDomainList(upstreamPolicyUrl, options.fetch);
        current();
        const known = new Set(activeMirrors(currentConfig));
        const discovered = await probeDiscoveredCandidates(upstream, known, 'upstream', MAX_UPSTREAM_DISCOVERY_PROBES);
        return {
          manifest_url: '',
          remote_mirrors: [],
          upstream_count: upstream.length,
          discovered,
        };
      }

      if (request.operation === 'login') {
        const { policy, saved } = await loadState();
        const email = request.email?.trim() ?? '', password = request.password ?? '';
        if (!email || email.length > 200 || !password || password.length > 200) throw new ZlibraryError('ZLIB_LOGIN_REJECTED', 'invalid input');
        const preferred = parseAllowedOrigin(request.origin ?? saved?.origin ?? (await preferredOrigin(policy)), policy);
        if (!preferred) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'origin not allowed');
        const explicitCustomOrigin = !!request.origin && !isBuiltInOrigin(preferred);
        // 密码只活在这一次请求里：不落盘、不进日志、不返回给任何调用方。
        const attempt = async (candidate: string) => {
          const value = await clientFor(candidate, policy).login(email, password);
          current();
          return value;
        };
        let origin = preferred, credentials: ZlibraryCredentials | null = null;
        try { credentials = await attempt(origin); }
        catch (error) {
          if (!mirrorFailure(error) || explicitCustomOrigin || !isBuiltInOrigin(preferred)) throw error;
          // 首选内置镜像连不上：用真 EAPI 探针选出健康的内置镜像，按实测延迟依次重试最多 3 个。
          const probed = await probeList(ZLIBRARY_MIRRORS, policy);
          const candidates = rankedOrigins(probed)
            .filter(item => item !== origin && isBuiltInOrigin(item))
            .slice(0, 3);
          for (const candidate of candidates) {
            try { credentials = await attempt(candidate); origin = candidate; break; }
            catch (retryError) { if (!mirrorFailure(retryError)) throw retryError; }
          }
          if (!credentials) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'no reachable mirror');
        }
        await store.save(origin, credentials, policy);
        await store.saveOrigin(origin, policy);
        return { logged_in: true, origin, switched: origin !== preferred };
      }

      if (request.operation === 'logout') { current(); await store.clear(); return { logged_in: false }; }

      if (request.operation === 'search') {
        const { policy, saved } = await requireSession();
        const query = request.query?.trim() ?? '';
        if (!query || query.length > 300) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'query');
        const outcome = await withBuiltInFailover(saved, policy, origin =>
          clientFor(origin, policy).search(saved.credentials, { ...request, query }),
        );
        current();
        return {
          scope: 'zlibrary_search',
          query,
          page: outcome.value.page,
          total_pages: outcome.value.totalPages,
          books: outcome.value.books.map(BOOK_FIELDS),
          origin: outcome.origin,
          ...(outcome.switched ? { switched: true } : {}),
        };
      }

      if (request.operation === 'feed') {
        const { policy, saved } = await requireSession();
        const outcome = await withBuiltInFailover(saved, policy, origin =>
          clientFor(origin, policy).feed(saved.credentials, request.kind, request.page),
        );
        current();
        return {
          scope: 'zlibrary_feed',
          kind: request.kind,
          page: outcome.value.page,
          total_pages: outcome.value.totalPages,
          books: outcome.value.books.map(BOOK_FIELDS),
          origin: outcome.origin,
          ...(outcome.switched ? { switched: true } : {}),
        };
      }

      if (request.operation === 'quota') {
        const { policy, saved } = await requireSession();
        const outcome = await withBuiltInFailover(saved, policy, origin =>
          clientFor(origin, policy).quota(saved.credentials),
        );
        return {
          scope: 'zlibrary_account',
          ...outcome.value,
          origin: outcome.origin,
          ...(outcome.switched ? { switched: true } : {}),
        };
      }

      if (request.operation !== 'download') throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'operation');
      if (downloading) throw new ZlibraryError('ZLIB_BUSY');
      const { policy, saved } = await requireSession();
      const id = request.id ?? '', hash = request.hash ?? '';
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || !/^[A-Za-z0-9._-]{1,128}$/.test(hash)) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'book reference');
      const vaults = await managedVaults();
      const vault = request.vault_id ? vaults.find(item => item.id === request.vault_id) : vaults[0];
      if (!vault) throw new ZlibraryError('ZLIB_LIBRARY_UNAVAILABLE');
      downloading = true;
      try {
        // 书籍元信息与下载链接获取是纯读操作：镜像失效时可在内置官方镜像池内自动故障转移。
        const meta = await withBuiltInFailover(saved, policy, async (origin) => {
          const client = clientFor(origin, policy);
          const book = await client.book(saved.credentials, id, hash);
          const url = await client.fileLink(saved.credentials, id, hash);
          return { book, url };
        });
        const { book, url } = meta.value;
        await fs.mkdir(stagingRoot, { recursive: true, mode: 0o700 });
        const staging = path.join(stagingRoot, `${randomUUID()}.part`);
        try {
          // 文件字节流下载本身不自动重试，保留原有不变量。
          await downloadToFile({
            url,
            target: staging,
            credentials: saved.credentials,
            maxBytes: VAULT_FILE_MAX_BYTES,
            fetch: options.fetch,
            origin: meta.origin,
            policy,
          });
          current();
          const extension = book.extension || (/\.([a-z0-9]{1,10})$/i.exec(new URL(url).pathname)?.[1] ?? '');
          const imported = await importIntoVault({ vaultDirectory: vault.directory, staging, name: safeBookName(book.title, extension), maxBytes: VAULT_FILE_MAX_BYTES });
          options.afterImport?.();
          return {
            status: 'local_saved', sync_status: 'not_confirmed', deduped: imported.deduped,
            vault_id: vault.id, path: imported.path, hash: imported.hash, size: imported.size,
            title: book.title, author: book.author, format: extension.toLowerCase(),
            origin: meta.origin,
            ...(meta.switched ? { switched: true } : {}),
          };
        } finally { await fs.rm(staging, { force: true }).catch(() => undefined); }
      } finally { downloading = false; }
    },
  };
}
export type ZlibraryService = ReturnType<typeof createZlibraryService>;
export { ZlibraryError, ZlibrarySessionError };
