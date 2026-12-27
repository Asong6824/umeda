import type { VaultSummary } from '@umeda/device-link';
import type {
  BlogWhiteboardEmbed,
  BlogWhiteboardItem,
  BlogWhiteboardLink,
  BlogWhiteboardSnapshot,
} from '@umeda/maker-shared/blog-studio';
import {
  isWhiteboard,
  metadataOf,
  readBoardText,
  resolveCard,
} from '@umeda/kos-workbench/cards/model';
import { displayTitle, EDIT_MAX_BYTES, splitMarkdown } from '@umeda/kos-workbench/documents';
import type { WorkbenchSnapshot } from '@umeda/kos-workbench/library/model';
import { isSystemPath } from '@umeda/kos-workbench/library/paths';

export interface KosWhiteboardOption {
  vaultId: string;
  vaultName: string;
  file: VaultSummary;
  title: string;
  modifiedAt: number;
}

const MAX_CARD_TEXT_CHARS = 8000;

function sanitizeCardMarkdownForPublicSnapshot(rawBody: string): string {
  // Replace wikilinks `[[target|alias]]` -> `alias`, `[[path/to/note]]` -> `note`
  // so no internal KOS folder paths leak into public blog snapshots.
  return rawBody
    .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, (_, _target: string, alias: string) => alias.trim())
    .replace(/\[\[([^[\]]+)\]\]/g, (_, target: string) => {
      const clean = target.split('#')[0].split('/').pop() ?? target;
      return clean.replace(/\.md$/i, '').trim();
    })
    .trim()
    .slice(0, MAX_CARD_TEXT_CHARS);
}

function safeColorString(extra?: Record<string, unknown>): string | undefined {
  const raw = extra?.color;
  if (typeof raw === 'string' && raw.trim().length > 0 && raw.trim().length <= 32) {
    return raw.trim();
  }
  return undefined;
}

async function readKosText(vaultId: string, file: VaultSummary): Promise<string | null> {
  const api = window.electronAPI?.kosLibrary;
  if (!api) return null;
  try {
    const reply = await api.call({ command: 'readText', args: { vaultId, file } });
    if (!reply?.ok || typeof reply.result !== 'string') return null;
    return reply.result;
  } catch {
    return null;
  }
}

export async function listAvailableKosWhiteboards(): Promise<{
  boards: KosWhiteboardOption[];
  filesByVault: Record<string, VaultSummary[]>;
}> {
  const api = window.electronAPI?.kosLibrary;
  if (!api) return { boards: [], filesByVault: {} };
  const ok = await api.available();
  if (!ok) return { boards: [], filesByVault: {} };

  const reply = await api.call({ command: 'snapshot' });
  if (!reply?.ok || !reply.result || typeof reply.result !== 'object' || !('catalog' in reply.result)) {
    return { boards: [], filesByVault: {} };
  }
  const snap = reply.result as WorkbenchSnapshot;
  const boards: KosWhiteboardOption[] = [];
  const filesByVault: Record<string, VaultSummary[]> = {};

  for (const vault of snap.catalog.vaults) {
    const files = (snap.catalog.files[vault.id] ?? []).filter(
      (f) => !f.deleted && !isSystemPath(f.path),
    );
    filesByVault[vault.id] = files;
    for (const file of files) {
      if (isWhiteboard(file)) {
        boards.push({
          vaultId: vault.id,
          vaultName: vault.name,
          file,
          title: displayTitle(file),
          modifiedAt: file.modifiedAt,
        });
      }
    }
  }

  boards.sort((a, b) => b.modifiedAt - a.modifiedAt);
  return { boards, filesByVault };
}

/**
 * Performs a one-time freeze & sanitization of a KOS whiteboard into a standalone
 * `BlogWhiteboardEmbed`. Zero private paths, vaultIds, documentIds, or AI metadata
 * are retained; subsequent edits inside KOS will NEVER mutate the article snapshot.
 */
export async function exportKosWhiteboardEmbed(
  option: KosWhiteboardOption,
  vaultFiles: VaultSummary[],
  options?: { existingId?: string; existingVersion?: number },
): Promise<BlogWhiteboardEmbed> {
  const rawBoard = await readKosText(option.vaultId, option.file);
  if (rawBoard === null) {
    throw new Error(`无法读取 KOS 白板「${option.title}」内容（请确认已同步至本机）。`);
  }

  const parsed = readBoardText(option.file.path, rawBoard);
  const items: BlogWhiteboardItem[] = [];

  for (const item of parsed.items) {
    const color = safeColorString(item.extra);
    if (item.kind === 'text' || item.kind === 'section') {
      items.push({
        id: item.id,
        kind: item.kind,
        x: Math.round(item.x),
        y: Math.round(item.y),
        width: Math.round(item.width),
        height: Math.round(item.height),
        ...(item.text ? { text: sanitizeCardMarkdownForPublicSnapshot(item.text) } : {}),
        ...(color ? { color } : {}),
      });
      continue;
    }

    // Card node: resolve and inline sanitized title + body, stripping all KOS identity/path refs
    const target = item.card ? resolveCard(item.card, vaultFiles) : undefined;
    let cardTitle = target ? displayTitle(target) : '未命名卡片';
    let cardBody = '';
    let cardTags: string[] = [];

    if (target) {
      const meta = metadataOf(target);
      if (Array.isArray(meta.tags)) {
        cardTags = meta.tags
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => t.trim())
          .slice(0, 8);
      }
      if (/\.(md|txt)$/i.test(target.path) && target.size <= EDIT_MAX_BYTES) {
        const rawCard = await readKosText(option.vaultId, target);
        if (rawCard !== null) {
          const { body } = splitMarkdown(rawCard);
          cardBody = sanitizeCardMarkdownForPublicSnapshot(body);
        }
      } else if (typeof target.excerpt === 'string' && target.excerpt.trim()) {
        cardBody = sanitizeCardMarkdownForPublicSnapshot(target.excerpt);
      }
    }

    items.push({
      id: item.id,
      kind: 'card',
      x: Math.round(item.x),
      y: Math.round(item.y),
      width: Math.round(item.width),
      height: Math.round(item.height),
      title: cardTitle,
      ...(cardBody ? { text: cardBody } : {}),
      ...(cardTags.length > 0 ? { tags: cardTags } : {}),
      ...(item.folded ? { folded: true } : {}),
      ...(color ? { color } : {}),
    });
  }

  const links: BlogWhiteboardLink[] = parsed.links.map((link) => {
    const color = safeColorString(link.extra);
    return {
      id: link.id,
      from: link.from,
      to: link.to,
      ...(link.label ? { label: link.label } : {}),
      ...(color ? { color } : {}),
    };
  });

  const now = Date.now();
  const snapshot: BlogWhiteboardSnapshot = {
    version: 1,
    exported_at: now,
    items,
    links,
  };

  const slugSafe = option.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const id = options?.existingId || `wb_${slugSafe ? `${slugSafe}_` : ''}${now.toString(36).slice(-5)}`;

  return {
    id,
    kind: 'whiteboard',
    title: option.title,
    height: 520,
    version: (options?.existingVersion ?? 0) + 1,
    source_board_label: option.title,
    snapshot,
    updated_at: now,
  };
}
