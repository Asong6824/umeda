import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { CreationArtifactRole, CreationPickedLocalFile } from '@cindy/maker-shared/creation-studio';

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.m4v']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']);
const DOC_EXTS = new Set(['.md', '.markdown', '.txt', '.docx', '.pdf']);
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;

export function currentDeviceHint(): string {
  return os.hostname() || 'local';
}

export function suggestArtifactFromPath(targetPath: string, isDirectory: boolean): {
  role: CreationArtifactRole;
  variant: string | null;
} {
  if (isDirectory) return { role: 'project_dir', variant: null };
  const ext = path.extname(targetPath).toLowerCase();
  const base = path.basename(targetPath, ext).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return { role: 'video', variant: null };
  if (ext in IMAGE_MIME_BY_EXT) {
    const ratio = /(3x4|4x3|1x1|16x9|9x16)/.exec(base)?.[1] ?? (base.includes('cover') ? 'default' : null);
    return { role: 'cover', variant: ratio };
  }
  if (AUDIO_EXTS.has(ext)) return { role: 'audio', variant: null };
  if (DOC_EXTS.has(ext)) {
    if (base.includes('script') || base.includes('notes')) return { role: 'script', variant: null };
    return { role: 'document', variant: null };
  }
  return { role: 'other', variant: null };
}

export async function statLocalEntity(targetPath: string): Promise<{
  exists: boolean;
  isDirectory: boolean;
  sizeBytes: number | null;
}> {
  if (!targetPath || !path.isAbsolute(targetPath) || targetPath.includes('\0')) {
    return { exists: false, isDirectory: false, sizeBytes: null };
  }
  try {
    const st = await fs.stat(targetPath);
    return {
      exists: true,
      isDirectory: st.isDirectory(),
      sizeBytes: st.isFile() ? st.size : null,
    };
  } catch {
    return { exists: false, isDirectory: false, sizeBytes: null };
  }
}

export async function describePickedLocalPath(targetPath: string): Promise<CreationPickedLocalFile> {
  const info = await statLocalEntity(targetPath);
  const { role, variant } = suggestArtifactFromPath(targetPath, info.isDirectory);
  return {
    path: targetPath,
    name: path.basename(targetPath) || targetPath,
    is_directory: info.isDirectory,
    size_bytes: info.sizeBytes,
    suggested_role: role,
    suggested_variant: variant,
    device_hint: currentDeviceHint(),
  };
}

/**
 * Read a bounded base64 preview for a persisted image artifact path.
 * Caller MUST supply a path already persisted on a saved CreationWork artifact,
 * never an arbitrary unverified path from Renderer.
 */
export async function readBoundImagePreview(targetPath: string): Promise<string | null> {
  if (!targetPath || !path.isAbsolute(targetPath) || targetPath.includes('\0')) return null;
  const ext = path.extname(targetPath).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext];
  if (!mime) return null;
  try {
    const st = await fs.stat(targetPath);
    if (!st.isFile() || st.size > MAX_PREVIEW_BYTES) return null;
    const bytes = await fs.readFile(targetPath);
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}
