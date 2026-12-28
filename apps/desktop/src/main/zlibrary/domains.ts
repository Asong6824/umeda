/**
 * Z-Library 镜像白名单、Proxy 与远端清单解析。
 *
 * 移植自 heartleo/zlib（MIT，Copyright (c) 2026 heartleo），保留其「只信任 HTTPS origin、
 * 凭据不出白名单」的边界：EAPI 的 remix_userid / remix_userkey 一旦发给攻击者控制的
 * 跳转目标就等于交出账号，所以镜像集合是安全边界而不是性能优化。
 */
import net from 'node:net';

/** 上游维护的内置镜像后缀；镜像更替频繁，取自实测可直连 /eapi 的域名。 */
const BUILT_IN_SUFFIXES = [
  '1lib.sk', 'article.sk', 'articles.sk', 'z-lib.by', 'z-lib.fm', 'z-lib.gd', 'z-lib.gl',
  'z-lib.sk', 'z-library.ec', 'z-library.im', 'z-library.qa', 'z-library.sk', 'z-library.website', 'zlib.bz',
] as const;

export const ZLIBRARY_DEFAULT_ORIGIN = 'https://z-lib.gd';

/** 上游 heartleo/zlib 维护内置白名单的源文件，用于显式刷新或全不可达时的候选发现。 */
export const UPSTREAM_DOMAIN_POLICY_URL =
  'https://raw.githubusercontent.com/heartleo/zlib/main/internal/zlib/domain_policy.go';

/** 图形界面里可选的内置镜像；顺序即展示顺序。 */
export const ZLIBRARY_MIRRORS: readonly string[] = BUILT_IN_SUFFIXES.map(suffix => `https://${suffix}`);

const MAX_DOMAIN_LIST_ENTRIES = 64;

export interface ZlibraryDomainPolicy {
  /** 用户显式确认信任的自定义/个人镜像（精确 host 匹配，不扩展到子域名）。 */
  userMirrors?: readonly string[];
  /** 来自用户显式配置的受信任远端清单的镜像（精确 host 匹配，不扩展到子域名）。 */
  remoteMirrors?: readonly string[];
}

function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, '');
}

function builtInHost(host: string): boolean {
  return BUILT_IN_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function isValidDomainHost(host: string): boolean {
  if (!host || host.length > 253 || net.isIP(host) !== 0 || !host.includes('.')) return false;
  for (const label of host.split('.')) {
    if (!label || label.length > 63 || label.startsWith('-') || label.endsWith('-')) return false;
    if (!/^[a-z0-9-]+$/.test(label)) return false;
  }
  return true;
}

/**
 * 归一化镜像 origin（可接受裸域名如 `libb.la` 或 `https://libb.la`）。
 * 拒绝明文 HTTP、端口、路径、查询、凭据、IP 地址、单标签主机名与非 ASCII 域名。
 */
export function parseMirrorOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  // 拒绝原始非 ASCII 字符，防止同形异义域名（IDN homograph）绕过校验；国际化域名须显式写 punycode (xn--)。
  if (!trimmed || trimmed.length > 200 || /[^\u0021-\u007e]/.test(trimmed)) return null;
  const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  let url: URL;
  try { url = new URL(withScheme); } catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  const host = normalizeHost(url.hostname);
  return isValidDomainHost(host) ? `https://${host}` : null;
}

/** 严格解析已带 `https://` 前缀的 origin（不接受裸域名），不做白名单判断。 */
function parseStrictHttpsOrigin(raw: unknown): { origin: string; host: string } | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith('https://') || /[^\u0021-\u007e]/.test(trimmed)) return null;
  let url: URL;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  const host = normalizeHost(url.hostname);
  if (!isValidDomainHost(host)) return null;
  return { origin: `https://${host}`, host };
}

function extraAllowedHosts(policy?: ZlibraryDomainPolicy): Set<string> {
  const hosts = new Set<string>();
  for (const list of [policy?.userMirrors, policy?.remoteMirrors]) {
    if (!list) continue;
    for (const item of list) {
      const origin = parseMirrorOrigin(item);
      if (origin) hosts.add(origin.slice('https://'.length));
    }
  }
  return hosts;
}

/** 是否属于内置官方后缀集合（含子域名）。 */
export function isBuiltInOrigin(raw: unknown): boolean {
  const parsed = parseStrictHttpsOrigin(raw);
  return !!parsed && builtInHost(parsed.host);
}

/** 裸域名或 origin 是否已被内置官方后缀覆盖。 */
export function isBuiltInMirror(raw: unknown): boolean {
  const origin = parseMirrorOrigin(raw);
  return !!origin && builtInHost(origin.slice('https://'.length));
}

/** 归一化后的 HTTPS origin；非白名单域名、端口、路径、查询、凭据一律拒绝。 */
export function parseAllowedOrigin(raw: unknown, policy?: ZlibraryDomainPolicy): string | null {
  const parsed = parseStrictHttpsOrigin(raw);
  if (!parsed) return null;
  if (builtInHost(parsed.host)) return parsed.origin;
  return extraAllowedHosts(policy).has(parsed.host) ? parsed.origin : null;
}

/** 请求（含重定向后的每一跳）是否仍处于白名单内。 */
export function isAllowedOrigin(url: URL, policy?: ZlibraryDomainPolicy): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = normalizeHost(url.hostname);
  if (!isValidDomainHost(host)) return false;
  return builtInHost(host) || extraAllowedHosts(policy).has(host);
}

/**
 * 判断某一跳是否允许继续携带当前会话的账号凭据。
 *
 * - 内置官方镜像发起的请求，只允许在内置官方后缀内跟随跳转携带凭据；
 * - 自定义镜像或远端清单镜像发起的请求，只允许同精确 host 携带凭据，防止把账号跨站转走。
 */
export function isAllowedForCredentials(target: URL, requestOrigin: string, policy?: ZlibraryDomainPolicy): boolean {
  if (target.protocol !== 'https:' || target.username || target.password || target.port) return false;
  const targetHost = normalizeHost(target.hostname);
  if (!isValidDomainHost(targetHost)) return false;
  const originParsed = parseStrictHttpsOrigin(requestOrigin);
  if (!originParsed) return false;
  if (builtInHost(originParsed.host)) return builtInHost(targetHost);
  return extraAllowedHosts(policy).has(originParsed.host) && targetHost === originParsed.host;
}

/**
 * 校验并归一化独立的 Z-Library Proxy URL（http / https / socks5 / socks5h）。
 * 拒绝携带账号密码的 Proxy URL，避免凭据以明文落盘。
 */
export function parseProxyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 200) return null;
  let url: URL;
  try { url = new URL(trimmed); } catch { return null; }
  const scheme = url.protocol.toLowerCase();
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(scheme)) return null;
  if (!url.hostname || url.username || url.password) return null;
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) return null;
  return `${scheme}//${url.host}`;
}

/** 转为 Chromium `session.setProxy({ proxyRules })` 接受的规则串。 */
export function toElectronProxyRules(proxyUrl: string): string {
  const normalized = parseProxyUrl(proxyUrl);
  if (!normalized) throw new Error('Invalid proxy URL');
  // Chromium 自动经 SOCKS5 远端解析 DNS，不接受 socks5h:// 协议名。
  return normalized.startsWith('socks5h://') ? `socks5://${normalized.slice('socks5h://'.length)}` : normalized;
}

/** 校验远端镜像清单 URL：仅允许 HTTPS、无内嵌凭据、非 IP 字面量。 */
export function parseManifestUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  let url: URL;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
  const host = normalizeHost(url.hostname);
  if (!isValidDomainHost(host)) return null;
  return url.toString();
}

/**
 * 解析远端镜像清单内容，支持：
 * 1) JSON 数组或 `{ mirrors / domains: [...] }`（兼容字符串与 `{ domain }` 对象）
 * 2) 上游 heartleo/zlib 的 Go `allowedDomainSuffixes = []string{ ... }` 片段
 * 3) 纯文本按行域名列表（非 HTML）
 */
export function parseDomainListContent(raw: string): string[] {
  const text = raw.trim();
  if (!text || text.startsWith('<')) return [];
  const collected: string[] = [];
  const push = (candidate: unknown) => {
    if (collected.length >= MAX_DOMAIN_LIST_ENTRIES) return;
    const normalized = parseMirrorOrigin(candidate);
    if (normalized && !collected.includes(normalized)) collected.push(normalized);
  };
  const collectArray = (items: unknown[]) => {
    for (const item of items) {
      if (typeof item === 'string') push(item);
      else if (item && typeof item === 'object') {
        const entry = item as Record<string, unknown>;
        push(entry.origin ?? entry.domain ?? entry.url);
      }
    }
  };

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) collectArray(parsed);
      else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (Array.isArray(obj.mirrors)) collectArray(obj.mirrors);
        if (Array.isArray(obj.domains)) collectArray(obj.domains);
      }
      return collected;
    } catch {
      return [];
    }
  }

  const goSlice = /allowedDomainSuffixes\s*=\s*\[\]string\s*\{([\s\S]*?)\}/.exec(text);
  if (goSlice) {
    for (const match of goSlice[1].matchAll(/"([^"]+)"/g)) push(match[1]);
    return collected;
  }

  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('//')) continue;
    push(clean);
  }
  return collected;
}
