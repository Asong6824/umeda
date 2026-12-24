import { z } from 'zod';
import type { XdtHelperToolRegistry } from '../umedaHelperToolRegistry.js';
import type { LiziMcpSessionContext } from '../types.js';
import { errorPayload, okPayload } from './_payload.js';

export type BookshelfRequest =
  | { operation: 'tabs'; limit?: number; after_tab_id?: string }
  | { operation: 'books'; query?: string; tab_id?: string; unclassified?: boolean; vault_id?: string; after_book_id?: string; limit?: number }
  | { operation: 'tab'; action: 'create' | 'rename' | 'delete'; tab_id: string; name?: string; vault_id?: string }
  | { operation: 'classify'; book_id: string; add_tab_ids?: string[]; remove_tab_ids?: string[] };
export type BookshelfCallback = (context: LiziMcpSessionContext, request: BookshelfRequest) => Promise<Record<string, unknown>>;
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const bookId = z.string().min(1).max(1400);
const limit = z.number().int().min(1).max(100).optional();
/** Progressive discovery stays in the existing knowledge category; no extra system tool schema. */
export function registerBookshelfTools(registry: XdtHelperToolRegistry, current: () => LiziMcpSessionContext, execute: BookshelfCallback) {
  const call = async (request: BookshelfRequest) => {
    const context = current(), writing = request.operation === 'tab' || request.operation === 'classify';
    if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的任务中调用。');
    try {
      const result = await execute(context, request);
      return result.ok === false ? errorPayload(String(result.errorCode ?? 'BOOKSHELF_UNAVAILABLE'), String(result.hint ?? '书架暂不可用。'), result) : okPayload(result);
    } catch {
      return errorPayload(writing ? 'BOOKSHELF_WRITE_UNCERTAIN' : 'BOOKSHELF_UNAVAILABLE', writing
        ? '未取得分类保存回执，可能已保存。先查询分类和书籍归类，不要自动重复写入。'
        : '书架查询未完成，请检查当前宿主 KOS 状态。');
    }
  };
  registry.register({ name: 'list_bookshelf_tabs', category: 'knowledge', inputShape: { limit, after_tab_id: id.optional() },
    description: '分页查询 KOS 书架的自定义内容分类 Tab。与桌面和手机界面共用 KOS 服务；仅当前执行宿主缓存的目录和分类，不扫描其他电脑，不读取书籍全文。partial 表示分类读取缺口。',
    handler: args => call({ ...args, operation: 'tabs' }) });
  registry.register({ name: 'query_bookshelf_books', category: 'knowledge', inputShape: {
    query: z.string().trim().min(1).max(300).optional(), tab_id: id.optional(), unclassified: z.boolean().optional(), vault_id: id.optional(), after_book_id: bookId.optional(), limit,
  }, description: '按书名、作者、路径或内容分类分页查询 KOS 书架的 PDF／EPUB。可查询指定 Tab 或未分类书籍；一本书可属于多个 Tab。返回 book_id、分类、来源路径和哈希，不下载或搜索原书全文。仅当前宿主缓存目录，非云端实时全库；用 next_after_book_id 续读，目录变化后从头查询。',
  handler: args => call({ ...args, operation: 'books' }) });
  registry.register({ name: 'manage_bookshelf_tab', category: 'knowledge', inputShape: {
    action: z.enum(['create', 'rename', 'delete']), tab_id: id.describe('创建时提供稳定的新 ID；重试沿用原 ID。其他操作用查询返回的 ID。'), name: z.string().trim().min(1).max(80).optional(), vault_id: id.optional(),
  }, description: '新建、改名或移除 KOS 书架内容分类，与界面使用同一保存入口。创建可选择已有 KOS 库存放分类元数据，默认第一个 KOS 库。移除仅移除分类与归类关系，不删除书籍、阅读记录或其他分类。local_saved 仅表示本机持久保存，既有同步稍后传播；回执未知先查询。',
  handler: args => call({ ...args, operation: 'tab' }) });
  registry.register({ name: 'classify_bookshelf_book', category: 'knowledge', inputShape: {
    book_id: bookId, add_tab_ids: z.array(id).max(100).optional(), remove_tab_ids: z.array(id).max(100).optional(),
  }, description: '把查询所得书籍加入或移出指定 KOS 书架分类 Tab，允许同时属于多个 Tab。仅修改明确列出的关系，保留其他分类、书籍原件与阅读记录。分类 ID 必须已存在；同一 ID 不能同时加入和移除。沿原 KOS 保存和同步链路，不移动原书；未知回执先查询核对。',
  handler: args => call({ ...args, operation: 'classify' }) });
}
