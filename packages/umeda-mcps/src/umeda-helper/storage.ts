import { z } from 'zod';
import type { CloudStorageRequest } from '@umeda/maker-shared/cloud-storage';
import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperToolRegistry } from '../umedaHelperToolRegistry.js';
import { errorPayload, okPayload } from './_payload.js';

export type CloudStorageCallback = (
  context: LiziMcpSessionContext,
  request: CloudStorageRequest,
) => Promise<Record<string, unknown>>;

const remotePathSchema = z.string().trim().min(1).max(1024);
const localPathSchema = z.string().trim().min(1).max(2000);
const objectIdSchema = z.string().trim().min(1).max(256);

export function registerCloudStorageTools(
  registry: XdtHelperToolRegistry,
  current: () => LiziMcpSessionContext,
  execute: CloudStorageCallback,
) {
  const call = async (request: CloudStorageRequest) => {
    const context = current();
    if (!context.sessionId) return errorPayload('NO_SESSION_CONTEXT', '请在宿主绑定的当前执行任务中调用。');
    try {
      const result = await execute(context, request);
      return result.ok === false
        ? errorPayload(String(result.errorCode ?? 'CLOUD_STORAGE_UNAVAILABLE'), String(result.hint ?? '云存储暂不可用。'), result)
        : okPayload(result);
    } catch {
      return errorPayload('CLOUD_STORAGE_UNAVAILABLE', '云存储操作未确认，请先查询状态后再决定是否重试。');
    }
  };

  registry.register({
    name: 'cloud_storage_status',
    category: 'storage',
    inputShape: {},
    description: '查看 Umeda 内置云存储（Google Drive）的连接状态、已授权账号邮箱、根目录名与配额；不返回任何 OAuth 密钥或令牌。未连接时引导主人在「创作 → 内容资产」的 Google Drive 卡片完成导入与授权。',
    handler: () => call({ operation: 'status' }),
  });

  registry.register({
    name: 'cloud_storage_upload',
    category: 'storage',
    inputShape: {
      local_path: localPathSchema.describe('本机待上传文件的绝对路径，如 /Users/xxx/video/out/naval/ep01.mp4。'),
      remote_path: remotePathSchema.describe('云端根目录下的相对路径，如 creation/video/naval/ep01/ep01.mp4。'),
      overwrite: z.boolean().optional().describe('同名文件是否覆盖更新（默认 true）。'),
      skip_if_unchanged: z.boolean().optional().describe('若云端已有同 MD5 文件则跳过上传（默认 true）。'),
    },
    description: '使用 Umeda 原生 Google Drive 分块断点续传将本机大文件（视频成片、音频、封面、素材、PDF 等）上传到云端；返回标准 CloudObjectRef（含 object_id、remote_path、web_url、sha256），可直接写入创作台账的 cloud_ref。',
    handler: (args) => call({ operation: 'upload_file', ...args }),
  });

  registry.register({
    name: 'cloud_storage_download',
    category: 'storage',
    inputShape: {
      object_id: objectIdSchema.optional().describe('云端文件 ID（与 remote_path 二选一，优先 object_id）。'),
      remote_path: remotePathSchema.optional().describe('云端相对路径。'),
      local_path: localPathSchema.describe('下载到的本机绝对路径（自动建父目录并原子落盘）。'),
      skip_if_unchanged: z.boolean().optional().describe('本机已有同 MD5 文件时跳过下载（默认 true）。'),
    },
    description: '从 Umeda 内置 Google Drive 流式下载文件到本机路径，支持按 MD5 自动跳过未变化文件。',
    handler: (args) => call({ operation: 'download_file', ...args }),
  });

  registry.register({
    name: 'cloud_storage_list',
    category: 'storage',
    inputShape: {
      remote_prefix: z.string().max(1024).optional().describe('要列出的云端相对目录前缀，留空则列出根目录。'),
      limit: z.number().int().min(1).max(200).optional(),
    },
    description: '列出 Umeda 内置 Google Drive 指定前缀下的文件夹与文件清单（含大小、MD5、object_id 与网页链接）。',
    handler: (args) => call({ operation: 'list', ...args }),
  });

  registry.register({
    name: 'cloud_storage_sync_dir',
    category: 'storage',
    inputShape: {
      direction: z.enum(['push', 'pull']).describe('push=本地目录增量上传到云端，pull=云端目录增量拉取到本地；只增不删（同 rclone copy）。'),
      local_dir: localPathSchema.describe('本机目录绝对路径。'),
      remote_prefix: z.string().max(1024).describe('云端目标相对目录前缀，如 projects/video-assets/public/series/naval。'),
      dry_run: z.boolean().optional().describe('仅预演统计差异，不实际传输。'),
      concurrency: z.number().int().min(1).max(6).optional().describe('并发传输数（默认 3，保护 Google Drive API 限流）。'),
    },
    description: '在本地目录与 Google Drive 之间执行只增不删的增量目录同步（等价 rclone copy，按 MD5 跳过未变化文件），可用于替代外置 rclone 同步项目媒体资产或批量归档。',
    handler: (args) => call({ operation: 'sync_dir', ...args }),
  });

  registry.register({
    name: 'cloud_storage_delete',
    category: 'storage',
    inputShape: {
      object_id: objectIdSchema.optional(),
      remote_path: remotePathSchema.optional(),
    },
    description: '将 Google Drive 上指定文件移入回收站（非不可逆硬删）；请仅在主人明确要求删除云端文件时调用。',
    handler: (args) => call({ operation: 'delete', ...args }),
  });
}
