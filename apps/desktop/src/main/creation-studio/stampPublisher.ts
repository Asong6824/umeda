import * as fs from 'node:fs/promises';
import path from 'node:path';
import { net } from 'electron';
import type { BlogMediaRef } from '@umeda/maker-shared/blog-studio';
import { importCloudStampsRelease } from '@umeda/maker-shared/creation-cloud-restore';
import {
  buildPublicStampsReleaseBundle,
  type StampReleaseSummary,
} from '@umeda/maker-shared/stamp-studio';
import type { CreationRequest, CreationResponse } from '@umeda/maker-shared/creation-studio';
import { activeSelfHostedRelay } from '../device-link/selfHostedRelayRouting';
import { createLogger } from '../logger';
import type { BlogPublisherCredentialStore } from './blogCredentials';
import { importLocalStampsRepo } from './stampImporter';
import type { CreationStudioStore } from './store';
import { uploadImageToTos, type FetchLike } from './tosUploader';

const log = createLogger('creation-stamps');
const MAX_STAMP_IMAGE_BYTES = 16 * 1024 * 1024;

const desktopFetch: FetchLike = (input, init) =>
  net.fetch(input, init as Parameters<typeof net.fetch>[1]) as unknown as Promise<Response>;

function makeStampsRev(nowMs = Date.now()): string {
  const iso = new Date(nowMs).toISOString().replace(/[-:.]/g, '').slice(0, 15);
  return `stamps-${iso}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function handleDesktopStampsOperation(
  request: CreationRequest,
  store: CreationStudioStore,
  credentials: BlogPublisherCredentialStore,
): Promise<CreationResponse | null> {
  try {
    switch (request.operation) {
      case 'upload_stamp_image': {
        const { meta, secrets } = await credentials.readFull();
        let uploaded_media: BlogMediaRef;
        const slot = request.slot ?? 'stamp';
        const channelKey = slot === 'stamp' ? 'life/train/stamp' : 'life/train/photos';

        if (secrets.tos_access_key && secrets.tos_secret_key && meta.tos_bucket && meta.tos_endpoint && meta.tos_region) {
          uploaded_media = await uploadImageToTos(
            {
              accessKeyId: secrets.tos_access_key,
              secretAccessKey: secrets.tos_secret_key,
              endpoint: meta.tos_endpoint,
              region: meta.tos_region,
              bucket: meta.tos_bucket,
              publicBaseUrl: meta.tos_public_base_url,
            },
            {
              filePath: request.file_path,
              dataBase64: request.data_base64,
              fileName: request.file_name,
              mimeType: request.mime_type,
              channel: channelKey,
              slug: request.station_id,
              alt: request.alt,
            },
            desktopFetch,
          );
        } else {
          const relay = activeSelfHostedRelay();
          if (!relay || relay.authMode !== 'none') {
            return {
              ok: false,
              errorCode: 'TOS_NOT_CONFIGURED',
              hint: '未连接个人 Cloudflare 中转，且本机未配置 TOS 密钥。',
            };
          }
          let dataBase64 = request.data_base64;
          let fileName = request.file_name;
          if (!dataBase64 && request.file_path) {
            const stat = await fs.stat(request.file_path);
            if (!stat.isFile()) {
              return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请选择普通图片文件。' };
            }
            if (stat.size > MAX_STAMP_IMAGE_BYTES) {
              return { ok: false, errorCode: 'IMAGE_TOO_LARGE', hint: '图片大小超过 16 MB 上限。' };
            }
            const bytes = await fs.readFile(request.file_path);
            dataBase64 = bytes.toString('base64');
            fileName = fileName || path.basename(request.file_path);
          }
          if (!dataBase64) {
            return { ok: false, errorCode: 'CREATION_INVALID_INPUT', hint: '请提供图片文件或剪贴板图片数据。' };
          }
          const uploadRes = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/stamps/media/upload`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              data_base64: dataBase64,
              file_name: fileName,
              mime_type: request.mime_type,
              station_id: request.station_id,
              slot,
              alt: request.alt,
            }),
          });
          const body = (await uploadRes.json().catch(() => ({}))) as { media?: BlogMediaRef; error?: string };
          if (!uploadRes.ok || !body.media) {
            return {
              ok: false,
              errorCode: uploadRes.status === 503 ? 'TOS_NOT_CONFIGURED' : 'TOS_UPLOAD_FAILED',
              hint: body.error || `云端 TOS 上传失败（HTTP ${uploadRes.status}）`,
            };
          }
          uploaded_media = body.media;
        }
        return { ok: true, uploaded_media };
      }

      case 'publish_stamps': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转，无法发布印章快照。' };
        }
        const state = await store.listStampsState();
        const nowMs = Date.now();
        const rev = makeStampsRev(nowMs);
        const { validation, bundle } = buildPublicStampsReleaseBundle(state, rev, nowMs);
        if (!validation.ok || !bundle) {
          return {
            ok: false,
            errorCode: 'STAMPS_VALIDATION_FAILED',
            hint: validation.errors[0]?.message || '印章发布前校验未通过，请先修复错误。',
            stamps_validation: validation,
          };
        }

        const res = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/stamps/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...bundle, note: request.note }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          return {
            ok: false,
            errorCode: 'STAMPS_PUBLISH_FAILED',
            hint: `云端印章快照发布失败（HTTP ${res.status}）${text ? `: ${text.slice(0, 140)}` : ''}`,
          };
        }

        for (const rec of state.stamps) {
          if (!rec.publish_enabled) continue;
          await store.upsertStamp({
            id: rec.id,
            station_id: rec.station_id,
            published_rev: rev,
            published_at: nowMs,
          });
        }

        return {
          ok: true,
          stamps_validation: validation,
          published_rev: rev,
          published_count: bundle.stampRecords.length,
        };
      }

      case 'list_stamps_releases': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: true, stamps_releases: [] };
        }
        const res = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/stamps/releases`);
        if (!res.ok) return { ok: true, stamps_releases: [] };
        const data = (await res.json()) as { releases?: StampReleaseSummary[] };
        return { ok: true, stamps_releases: Array.isArray(data.releases) ? data.releases : [] };
      }

      case 'rollback_stamps_release': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转。' };
        }
        const res = await desktopFetch(`${relay.baseUrl.replace(/\/+$/, '')}/api/stamps/rollback`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ rev: request.rev }),
        });
        if (!res.ok) {
          return { ok: false, errorCode: 'STAMPS_ROLLBACK_FAILED', hint: `回滚印章版本失败（HTTP ${res.status}）` };
        }
        return { ok: true, published_rev: request.rev };
      }

      case 'import_local_stamps_repo': {
        const cfg = await credentials.readFull();
        const repoPath = request.repo_path?.trim() || cfg.meta.local_repo_path;
        if (!repoPath) {
          return {
            ok: false,
            errorCode: 'REPO_PATH_REQUIRED',
            hint: '请先选择或填写本地 personalsite 仓库路径（如 /path/to/personalsite）。',
          };
        }
        const result = await importLocalStampsRepo(store, repoPath, {
          overwriteExisting: request.overwrite_existing === true,
        });
        if (request.repo_path?.trim() && request.repo_path.trim() !== cfg.meta.local_repo_path) {
          await credentials.updateConfig({ local_repo_path: request.repo_path.trim() });
        }
        return { ok: true, ...result };
      }

      case 'import_cloud_stamps_release': {
        const relay = activeSelfHostedRelay();
        if (!relay || relay.authMode !== 'none') {
          return { ok: false, errorCode: 'RELAY_UNAVAILABLE', hint: '未连接到个人 Cloudflare 中转，无法拉取云端印章快照。' };
        }
        const cfg = await credentials.readFull();
        const result = await importCloudStampsRelease(store, {
          relayBaseUrl: relay.baseUrl,
          fetcher: desktopFetch,
          rev: request.rev,
          overwriteExisting: request.overwrite_existing === true,
          publicReadToken: cfg.secrets.public_read_token,
        });
        return { ok: true, ...result };
      }

      case 'export_stamps_archive': {
        const targetDir = request.target_dir?.trim();
        if (!targetDir) {
          return { ok: false, errorCode: 'EXPORT_DIR_REQUIRED', hint: '请选择导出目录。' };
        }
        const rootDir = path.resolve(targetDir);
        await fs.mkdir(rootDir, { recursive: true });
        const state = await store.listStampsState();
        const filteredStamps = request.include_unpublished === true
          ? state.stamps
          : state.stamps.filter((s) => s.publish_enabled);
        const outPath = path.join(rootDir, 'stamps-archive.json');
        await fs.writeFile(
          outPath,
          JSON.stringify(
            {
              exportedAt: new Date().toISOString(),
              stations: state.stations,
              stamps: filteredStamps,
              routes: state.routes,
              journeys: state.journeys,
            },
            null,
            2,
          ),
          'utf8',
        );
        return {
          ok: true,
          exported_count: filteredStamps.length,
          exported_dir: rootDir,
          exported_stamps_path: outPath,
        };
      }

      default:
        return null;
    }
  } catch (error) {
    log.warn('stamps studio desktop operation failed', {
      operation: request.operation,
      error: error instanceof Error ? error.message : String(error),
    });
    return {
      ok: false,
      errorCode: 'STAMPS_OPERATION_FAILED',
      hint: error instanceof Error ? error.message : '车站印章操作失败，请稍后重试。',
    };
  }
}
