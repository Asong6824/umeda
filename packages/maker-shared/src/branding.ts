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

/** Primary Agent identity. */
export const BRAND_NAME = 'Umeda';

/** Personal Umeda client presentation only. Never use for system prompts or storage identity. */
export const APP_DISPLAY_NAME = 'Umeda';


/** Display the provisioned default teammate without rewriting its saved profile. */
export function companionDisplayName(bot: { id: string; templateId?: string; name: string }): string {
  return (bot.templateId === 'cindy' || bot.id === 'cindy-default') && (bot.name === BRAND_NAME || bot.name === 'Cindy')
    ? APP_DISPLAY_NAME : bot.name;
}
