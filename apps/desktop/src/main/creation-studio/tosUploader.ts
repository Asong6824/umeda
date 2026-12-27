import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { BlogMediaRef } from '@umeda/maker-shared/blog-studio';

export interface TosUploadConfig {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string; // e.g. tos-cn-beijing.volces.com
  region: string;   // e.g. cn-beijing
  bucket: string;   // e.g. blog-assets-asong
  publicBaseUrl: string; // e.g. https://blog-assets-asong.tos-cn-beijing.volces.com
}

export interface TosUploadInput {
  filePath?: string;
  dataBase64?: string;
  fileName?: string;
  mimeType?: string;
  channel?: string;
  slug?: string;
  alt?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function uriEncodePath(objectKey: string): string {
  return objectKey
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

function safePathSegment(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || fallback;
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * Pure Node.js Volcengine TOS V4 (TOS4-HMAC-SHA256) signature builder.
 * Compatible with Volcengine TOS S3/TOS PUT object API with zero external CLI dependencies.
 */
export function buildTosPutHeaders(params: {
  config: TosUploadConfig;
  objectKey: string;
  payload: Buffer;
  contentType: string;
  now?: Date;
}): { url: string; headers: Record<string, string>; payloadHash: string } {
  const { config, objectKey, payload, contentType } = params;
  const now = params.now ?? new Date();
  const { amzDate, dateStamp } = formatAmzDate(now);
  const endpointHost = config.endpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const host = endpointHost.startsWith(`${config.bucket}.`)
    ? endpointHost
    : `${config.bucket}.${endpointHost}`;
  const canonicalUri = `/${uriEncodePath(objectKey)}`;
  const payloadHash = sha256Hex(payload);

  const rawHeaders: Record<string, string> = {
    'cache-control': 'public, max-age=31536000, immutable',
    'content-type': contentType,
    host,
    'x-tos-acl': 'public-read',
    'x-tos-content-sha256': payloadHash,
    'x-tos-date': amzDate,
  };

  const sortedKeys = Object.keys(rawHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${rawHeaders[k].trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    'PUT',
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${config.region}/tos/request`;
  const stringToSign = [
    'TOS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(config.secretAccessKey, dateStamp);
  const kRegion = hmacSha256(kDate, config.region);
  const kService = hmacSha256(kRegion, 'tos');
  const kSigning = hmacSha256(kService, 'request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `TOS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const { host: _host, ...sendHeaders } = rawHeaders;
  return {
    url: `https://${host}${canonicalUri}`,
    headers: {
      ...sendHeaders,
      authorization,
    },
    payloadHash,
  };
}

export async function uploadImageToTos(
  config: TosUploadConfig,
  input: TosUploadInput,
  fetchImpl: FetchLike,
  nowMs = Date.now(),
): Promise<BlogMediaRef> {
  let bytes: Buffer;
  let inferredExt = '';
  let mimeType = input.mimeType?.trim().toLowerCase() ?? '';

  if (input.filePath) {
    const stat = await fs.stat(input.filePath);
    if (!stat.isFile()) {
      throw new Error('所选路径不是有效图片文件。');
    }
    if (stat.size > MAX_IMAGE_BYTES) {
      throw new Error(`图片超过最大限制（${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB）。`);
    }
    bytes = await fs.readFile(input.filePath);
    inferredExt = path.extname(input.filePath).replace(/^\./, '').toLowerCase();
  } else if (input.dataBase64) {
    const cleaned = input.dataBase64.replace(/^data:([^;]+);base64,/, (_, capturedMime: string) => {
      if (!mimeType && capturedMime) mimeType = capturedMime.toLowerCase();
      return '';
    });
    bytes = Buffer.from(cleaned, 'base64');
    if (bytes.byteLength === 0) {
      throw new Error('图片内容为空。');
    }
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(`图片超过最大限制（${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB）。`);
    }
    if (input.fileName) {
      inferredExt = path.extname(input.fileName).replace(/^\./, '').toLowerCase();
    }
  } else {
    throw new Error('请提供本地文件路径或图片数据。');
  }

  if (!mimeType && inferredExt && MIME_BY_EXT[inferredExt]) {
    mimeType = MIME_BY_EXT[inferredExt];
  }
  const ext = (mimeType && EXT_BY_MIME[mimeType]) || (inferredExt && MIME_BY_EXT[inferredExt] ? inferredExt : '');
  if (!ext || !mimeType.startsWith('image/')) {
    throw new Error('仅支持上传 PNG / JPG / WebP / GIF / AVIF / SVG 图片格式。');
  }

  const hash = sha256Hex(bytes);
  const channelSeg = safePathSegment(input.channel, 'general');
  const slugSeg = safePathSegment(input.slug?.split('/').pop(), 'assets');
  const objectKey = `blog/${channelSeg}/${slugSeg}/${hash.slice(0, 16)}.${ext}`;

  const { url, headers } = buildTosPutHeaders({
    config,
    objectKey,
    payload: bytes,
    contentType: mimeType,
    now: new Date(nowMs),
  });

  const response = await fetchImpl(url, {
    method: 'PUT',
    headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`TOS 上传失败（HTTP ${response.status}）${errText ? `: ${errText.slice(0, 180)}` : ''}`);
  }

  const baseUrl = config.publicBaseUrl.trim().replace(/\/+$/, '') || `https://${config.bucket}.${config.endpoint.replace(/^https?:\/\//, '')}`;
  const publicUrl = `${baseUrl}/${uriEncodePath(objectKey)}`;

  return {
    id: `media_${randomUUID().slice(0, 10)}`,
    url: publicUrl,
    sha256: hash,
    object_key: objectKey,
    alt: input.alt?.trim() || null,
    size_bytes: bytes.byteLength,
    mime_type: mimeType,
    uploaded_at: nowMs,
  };
}
