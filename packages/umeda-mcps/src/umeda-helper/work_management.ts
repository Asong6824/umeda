import { z } from 'zod';
import type { WorkManagementRequest } from '@umeda/maker-shared/work-management';
import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperToolRegistry } from '../umedaHelperToolRegistry.js';
import { errorPayload, okPayload } from './_payload.js';

export type WorkManagementCallback = (context: LiziMcpSessionContext, request: WorkManagementRequest) => Promise<Record<string, unknown>>;
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const ids = z.array(id).max(20);
const title = z.string().trim().min(1).max(300);
const description = z.string().max(8000);
const progress = z.strictObject({ percent: z.number().min(0).max(100), basis: z.string().trim().min(1).max(2000) }).nullable();
const knowledgeLink = z.strictObject({
  vault_id: id,
  path: z.string().trim().min(1).max(1024),
  document_id: z.string().trim().min(1).max(256).optional(),
  title: title.optional(),
});
const knowledgeLinks = z.array(knowledgeLink).max(40);

export function registerWorkManagementTools(registry: XdtHelperToolRegistry, current: () => LiziMcpSessionContext, execute: WorkManagementCallback) {
  const call = async (request: WorkManagementRequest) => {
    const context = current();
    if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
    try {
      const result = await execute(context, request);
      return result.ok === false ? errorPayload(String(result.errorCode ?? 'WORK_MANAGEMENT_UNAVAILABLE'), String(result.hint ?? '工作管理暂不可用。'), result) : okPayload(result);
    } catch {
      return errorPayload('WORK_MANAGEMENT_UNAVAILABLE', '操作结果未确认。写入请保留相同 request_id 与内容重试以取回原回执；不要换 ID 重复更新。');
    }
  };
  registry.register({ name: 'get_work_sync_status', category: 'work', inputShape: {},
    description: '主人询问多端进度或同步时，按需读取本机工作管理的待发送数量、最近云端联系时间与冲突摘要。不是触发完整上下文加载，不代表其他设备已读到；网络暂停时本机修改仍保留。', handler: () => call({ operation: 'sync_status' }) });
  registry.register({ name: 'get_work_sync_conflict', category: 'work', inputShape: { request_id: id },
    description: '按需读取一个工作同步冲突的本机当前内容、最新已收到的共享内容和原工作记录。只读取指定冲突，不递归读取其他对象、代码或 KOS。先比较后再向主人解释取舍。', handler: args => call({ ...args, operation: 'sync_conflict' }) });
  registry.register({ name: 'resolve_work_sync_conflict', category: 'work', inputShape: { request_id: id, choice: z.enum(['local', 'remote']) },
    description: '仅在主人明确选定保留哪份内容后处理指定同步冲突。local 把本机内容作为新操作重新排队；remote 使用共享版本并放弃相关的本机待发送修改及其后续关联修改，原回执保留。不要自行替主人选择覆盖；遇到创建冲突或范围过大保留草稿并说明原因。', handler: args => call({ ...args, operation: 'sync_resolve' }) });
  registry.register({ name: 'list_work_items', category: 'work', inputShape: {
    kind: z.enum(['goal', 'project', 'task']).optional(), query: z.string().max(200).optional(), project_id: id.optional(), goal_id: id.optional(),
    trashed: z.boolean().optional(), knowledge_vault_id: id.optional(), knowledge_document_id: z.string().trim().min(1).max(256).optional(), knowledge_path: z.string().trim().min(1).max(1024).optional(),
    after: id.optional(), limit: z.number().int().min(1).max(50).optional(),
  }, description: '主人明确要求时，按需查找 Umeda 的业务目标、项目、任务（与执行 Session 不同）。支持 trashed=true 查看回收站，或按 knowledge_vault_id + knowledge_document_id/path 反查关联某篇 KOS 文档的工作对象。各 Agent 共用当前宿主的同一份记录；返回有界摘要，不读取全部正文或 KOS。', handler: args => call({ ...args, operation: 'list' }) });
  registry.register({ name: 'get_work_item', category: 'work', inputShape: { id, before_record: z.number().int().positive().safe().optional() },
    description: '按主人请求读取一个业务对象、revision、直接关联 ID 和该对象最近工作记录。before_record 使用 next_before_record 读取更早记录；关联对象和 KOS 正文须按需另读，不递归装载。进度为有依据的人工／Agent 报告，不是宿主独立验证。', handler: args => call({ ...args, operation: 'get' }) });
  registry.register({ name: 'create_work_item', category: 'work', inputShape: { request_id: id, kind: z.enum(['goal', 'project', 'task']), title, description: description.optional(), project_ids: ids.optional(), goal_ids: ids.optional(), knowledge_links: knowledgeLinks.optional() },
    description: '按主人要求新建简单的目标、项目或业务任务，只有标题必需，无需先建立完整层级。request_id 为本次操作生成并在重试时保持不变；关系用已有对象 ID，可附带 knowledge_links 关联 KOS 文档。目标／项目初始 doing，任务 todo；本机保存，不表示其他设备已同步。', handler: args => call({ ...args, operation: 'create' }) });
  registry.register({ name: 'get_work_progress_record', category: 'work', inputShape: { request_id: id },
    description: '按需读取一份工作记录的完整 JSON，含本次变更前后、来源执行任务与引擎、验证自述和更新依据；用于核实历史或取回丢失回执。不会读取代码、原始工具日志或关联 KOS 正文。', handler: args => call({ ...args, operation: 'record' }) });
  registry.register({ name: 'update_work_progress', category: 'work', inputShape: {
    request_id: id, summary: z.string().trim().min(1).max(4000),
    recorded_at: z.number().int().min(1).max(8_640_000_000_000_000).optional(),
    changes: z.array(z.strictObject({ id, expected_revision: z.number().int().positive().safe(), title: title.optional(), description: description.optional(), status: z.enum(['todo', 'doing', 'done', 'blocked', 'cancelled']).optional(), project_ids: ids.optional(), goal_ids: ids.optional(), progress: progress.optional(), knowledge_links: knowledgeLinks.optional(), trashed: z.boolean().optional() })).min(1).max(20),
    verification: z.array(z.strictObject({ description: z.string().min(1).max(1000), outcome: z.enum(['reported_passed', 'reported_failed', 'not_run', 'unknown']), evidence: z.string().max(2000).optional() })).max(20).optional(),
  }, description: '主人明确要求更新进度、补录任意时间进展、维护知识关联或移入／恢复回收站时，把本次成果一次原子写入业务任务、项目记录和关联目标。可选 recorded_at（毫秒时间戳）用于补录历史或指定时间进展；若补录时间早于当前完成度时间，会记入历史与时间轴而不覆盖最新完成度。trashed=true 移入回收站（软删除，不永久删除）、trashed=false 恢复；先按需读取相关对象获得 revision；changes 仅填需要改的字段，其余保留。', handler: args => call({ ...args, operation: 'update' }) });
}
