/**
 * Z-Library 镜像白名单。
 *
 * 移植自 heartleo/zlib（MIT，Copyright (c) 2026 heartleo），保留其「只信任 HTTPS origin、
 * 凭据不出白名单」的边界：EAPI 的 remix_userid / remix_userkey 一旦发给攻击者控制的
 * 跳转目标就等于交出账号，所以镜像集合是安全边界而不是性能优化。
 */

/** 上游维护的内置镜像后缀；镜像更替频繁，取自实测可直连 /eapi 的域名。 */
const BUILT_IN_SUFFIXES = [
  '1lib.sk', 'article.sk', 'articles.sk', 'z-lib.by', 'z-lib.fm', 'z-lib.gd', 'z-lib.gl',
  'z-lib.sk', 'z-library.ec', 'z-library.im', 'z-library.qa', 'z-library.sk', 'z-library.website', 'zlib.bz',
] as const;

export const ZLIBRARY_DEFAULT_ORIGIN = 'https://z-lib.gd';

/** 图形界面里可选的内置镜像；顺序即展示顺序。 */
export const ZLIBRARY_MIRRORS: readonly string[] = BUILT_IN_SUFFIXES.map(suffix => `https://${suffix}`);

function builtInHost(host: string): boolean {
  return BUILT_IN_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

/** 归一化后的 HTTPS origin；非白名单域名、端口、路径、查询、凭据一律拒绝。 */
export function parseAllowedOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 200) return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.port) return null;
  if (url.pathname !== '/' || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return builtInHost(host) ? `https://${host}` : null;
}

/** 请求（含重定向后的每一跳）是否仍处于白名单内，决定这一跳带不带账号凭据。 */
export function isAllowedOrigin(url: URL): boolean {
  return url.protocol === 'https:' && !url.username && !url.password && builtInHost(url.hostname.toLowerCase().replace(/\.$/, ''));
}
