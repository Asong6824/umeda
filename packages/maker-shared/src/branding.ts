/**
 * branding — UI 展示与 Agent 既有身份分别维护，不混用。
 *
 * 个人客户端使用 APP_DISPLAY_NAME；BRAND_NAME 保留现有 Agent 契约，
 * 不能因界面改名而顺带修改系统提示词。
 *
 * 边界（改名时也【不要】跟随本常量变化的标识符，改了会造成数据迁移事故）：
 * 磁盘 / 协议 / 系统注册层标识符统一由 brandIdentity.ts 管理（2026-07 身份翻转时
 * 一次性切换并各自钉死），包括深链协议、userData 目录名、productName、deviceId
 * 前缀、AppUserModelId、bundle id，以及浏览器自动化的受管 profile 目录名
 * （mcp-integrations/browser.ts 的 MANAGED_PROFILE，翻转时定格 'Cindy'）。
 * 这些标识符之后同样不跟随本常量变化——与展示名解耦正是本模块存在的意义。
 *
 * 稳定标识符边界由本模块常量和相关测试维护，不随展示名迁移。
 */

/** Existing Agent identity. UI consumers must use APP_DISPLAY_NAME instead. */
export const BRAND_NAME = 'Cindy';

/** Personal Umeda client presentation only. Never use for system prompts or storage identity. */
export const APP_DISPLAY_NAME = 'Umeda';

/**
 * Adapt bundled UI copy before interpolation, never user content. Keep service
 * names, URLs, commands and compatibility paths intact. Legacy locale copy can
 * still contain the old display name; new copy should use {{appName}} instead.
 */
export function appDisplayText(text: string): string {
  return text.replace(
    /(https?:\/\/[^\s<>"']+|`[^`]*`|(?:[A-Za-z]:[\\/]|\/)[^\s<>"']+|\bCindy(?:Global|Dev|\.app|\.exe)\b|\bCindy\s+AI\b)|(?<![A-Za-z0-9_@./\\-])(?:Cindy|CINDY)(?![A-Za-z0-9_/\\]|\.[A-Za-z0-9])/g,
    (_match, technical: string | undefined) => technical ?? APP_DISPLAY_NAME,
  );
}

/** Copy the bundled locale tree once at load; keys and caller-owned values are unchanged. */
export function appDisplayResources<T>(bundle: T): T {
  const visit = (value: unknown): unknown => {
    if (typeof value === 'string') return appDisplayText(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    }
    return value;
  };
  return visit(bundle) as T;
}

/** Display the provisioned default teammate without rewriting its saved profile. */
export function companionDisplayName(bot: { id: string; templateId?: string; name: string }): string {
  return (bot.templateId === 'cindy' || bot.id === 'cindy-default') && bot.name === BRAND_NAME
    ? APP_DISPLAY_NAME : bot.name;
}
