/**
 * 流式下载到暂存目录。
 *
 * 移植自 heartleo/zlib（MIT，Copyright (c) 2026 heartleo）download.go 的安全部分：重定向逐跳手动处理，离开受信任
 * 镜像边界的那一跳立即剥离 remix 凭据与 Cookie；拒绝 HTML 拦截页；下载只发生在用户或 Agent
 * 明确请求的那一次，失败不自动重试。
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAllowedForCredentials, isAllowedOrigin, type ZlibraryDomainPolicy } from './domains';
import { ZlibraryError, type ZlibraryCredentials, type ZlibraryFetch } from './client';

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 10;

export interface DownloadResult { size: number; hash: string }

/** 写入 target（必须是调用方给定的唯一路径）；返回大小与全文 sha256。 */
export async function downloadToFile(options: {
  url: string; target: string; credentials: ZlibraryCredentials | null;
  maxBytes: number; fetch: ZlibraryFetch; signal?: AbortSignal;
  /** 发起本次下载的镜像 origin，用于自定义镜像的精确 host 凭据边界判断。 */
  origin?: string;
  policy?: ZlibraryDomainPolicy;
}): Promise<DownloadResult> {
  let current = new URL(options.url);
  let response: Response | undefined;
  const allowCredentialsOn = (target: URL): boolean =>
    options.origin
      ? isAllowedForCredentials(target, options.origin, options.policy)
      : isAllowedOrigin(target, options.policy);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== 'https:') throw new ZlibraryError('ZLIB_UNAVAILABLE', 'insecure redirect');
    const headers: Record<string, string> = {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en-US,en;q=0.9',
    };
    // 凭据只发给受信任镜像；CDN 跳转可以跟，但不带账号。
    if (options.credentials && allowCredentialsOn(current)) {
      headers['remix-userid'] = options.credentials.userId;
      headers['remix-userkey'] = options.credentials.userKey;
      headers.cookie = `remix_userid=${options.credentials.userId}; remix_userkey=${options.credentials.userKey}`;
    }
    try { response = await options.fetch(current.toString(), { headers, redirect: 'manual', signal: options.signal }); }
    catch { throw new ZlibraryError('ZLIB_UNAVAILABLE', 'network'); }
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel().catch(() => undefined);
      current = new URL(location, current);
      response = undefined;
      continue;
    }
    break;
  }
  if (!response) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'too many redirects');
  if (response.status === 513 || response.status === 517) throw new ZlibraryError('ZLIB_BOT_PROTECTION');
  if (!response.ok) throw new ZlibraryError('ZLIB_UNAVAILABLE', `http ${response.status}`);
  if (/html/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => undefined);
    throw new ZlibraryError('ZLIB_BOT_PROTECTION');
  }
  const contentEncoding = response.headers.get('content-encoding')?.trim() ?? '';
  const decompressedByTransport = !!contentEncoding && !/^identity$/i.test(contentEncoding);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (!decompressedByTransport && declared > options.maxBytes) throw new ZlibraryError('ZLIB_REJECTED', 'file too large');
  const reader = response.body?.getReader();
  if (!reader) throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'empty body');
  const digest = createHash('sha256');
  let size = 0;
  const file = await fs.open(options.target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    for (;;) {
      if (options.signal?.aborted) throw new ZlibraryError('ZLIB_UNAVAILABLE', 'cancelled');
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > options.maxBytes) { await reader.cancel(); throw new ZlibraryError('ZLIB_REJECTED', 'file too large'); }
      digest.update(chunk.value);
      await file.write(chunk.value);
    }
    await file.sync();
  } catch (error) {
    await file.close().catch(() => undefined);
    await fs.rm(options.target, { force: true }).catch(() => undefined);
    throw error;
  }
  await file.close();
  if (!decompressedByTransport && declared && declared !== size) {
    await fs.rm(options.target, { force: true }).catch(() => undefined);
    throw new ZlibraryError('ZLIB_INVALID_RESPONSE', 'size mismatch');
  }
  return { size, hash: digest.digest('hex') };
}
