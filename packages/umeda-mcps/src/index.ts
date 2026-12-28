/**
 * @umeda/mcps
 *
 * Reusable MCP server factories plus provider helpers. Hosts inject their own
 * auth, storage, media, and transport adapters instead of this package reaching
 * back into a concrete desktop app.
 */

export const VERSION = '0.0.0';

export * from './types.js';
export * from './providers.js';
export type { ToolCallAuthorization, ToolCallAuthorizer } from './tool-call-authority.js';

// feishu/ OpenAPI MCP 模块已于 2026-07-22 整体退役:能力早已迁入插件
// xd-feishu(2026-07-16 摘壳),其直通面生成器 + vendored OpenAPI 数据源也已
// 迁入独立插件包。活着的飞书 bot 走 lizi_feishuBot*
// + @umeda/@umeda/im,与本已删模块无关。

export * from './umeda_feishuBotMcpServer.js';
export * from './umeda_wechatMcpServer.js';
export * from './umeda_feishuBotToolRegistry.js';

export * from './umeda_schedulerMcpServer.js';
export * from './umeda_schedulerToolRegistry.js';
export * from './scheduler/index.js';

export * from './umeda_sshMcpServer.js';
export * from './ssh/registry.js';
export * from './ssh/index.js';

export * from './umedaHelperMcpServer.js';
export * from './umedaHelperToolRegistry.js';
export type { KnowledgeRequest, KnowledgeCallback, KnowledgeCardSourceInput } from './umeda-helper/knowledge.js';
export type { BookshelfRequest, BookshelfCallback } from './umeda-helper/bookshelf.js';
export type { ZlibraryRequest, ZlibraryCallback } from './umeda-helper/zlibrary.js';
export type { WorkRecordRequest, WorkRecordsCallback } from './umeda-helper/work_records.js';
export type { WorkManagementCallback } from './umeda-helper/work_management.js';
export type { CreationStudioCallback } from './umeda-helper/creation.js';
export type { CloudStorageCallback } from './umeda-helper/storage.js';
export * from './umeda-helper/index.js';

export { createCindyDocsMcpServer } from './umeda_docsMcpServer.js';
export * from './umeda_docsToolRegistry.js';
export * from './umeda-docs/index.js';

export * from './orca/index.js';

export * from './session-context.js';
export * from './session-path-auth.js';

export * from './lsp/index.js';

export * from './android/index.js';
export * from './browser/index.js';
export * from './computer/index.js';


export { TEAMMATE_CONTROL_GUIDANCE, BOT_CONTROL_GUIDANCE, type BotControlState, type TeammateCapabilityKind } from './umeda-helper/bot_capabilities.js';
export {
  TEAMMATE_SYSTEM_SKILL_IDS, TEAMMATE_SYSTEM_SKILLS, TEAMMATE_SYSTEM_SKILL_TOOLS, TEAMMATE_CORE_TOPICS,
  teammateDeniedTools, teammateSystemSkillsOff, type TeammateSystemSkillId,
} from './umeda-helper/teammate_skills.js';

export type { AppModelsRequest } from './umeda-helper/app_models.js';
