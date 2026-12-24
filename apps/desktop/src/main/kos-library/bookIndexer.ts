/**
 * Desktop background book indexer.
 *
 * Quietly extracts chapter plain text from locally mirrored EPUB books so KOS
 * full-text search covers books immediately without requiring the user to keep
 * the reader open. Uses existing `LibraryService.indexBookPart` / `completeBookIndex`
 * contracts, respects host lifecycle, and never downloads remote books just to index.
 */
import * as fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type { VaultSummary } from '@umeda/device-link';
import type { LibraryService } from '@umeda/kos-workbench/library/service';
import { resolveBookFileOnDisk } from './bookProtocol';
import { createLogger } from '../logger';

const log = createLogger('kos-book-indexer');
const MAX_PART_UTF8_BYTES = 120 * 1024;
const MAX_PARTS_PER_BOOK = 5000;

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n) || 32))
    .replace(/\s+/g, ' ')
    .trim();
}

function splitUtf8Chunks(text: string, maxBytes: number): string[] {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= maxBytes) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + Math.floor(maxBytes / 3));
    while (end < text.length && encoder.encode(text.slice(start, end + 1024)).length <= maxBytes) {
      end = Math.min(text.length, end + 1024);
    }
    if (end <= start) end = Math.min(text.length, start + 1024);
    out.push(text.slice(start, end));
    start = end;
  }
  return out;
}

async function extractEpubParts(diskPath: string): Promise<Array<{ text: string; location: string; label: string }>> {
  const bytes = await fs.readFile(diskPath);
  const zip = await JSZip.loadAsync(bytes);
  const containerXml = await zip.file('META-INF/container.xml')?.async('string');
  if (!containerXml) return [];
  const rootMatch = /full-path\s*=\s*["']([^"']+)["']/i.exec(containerXml);
  const opfPath = rootMatch?.[1];
  if (!opfPath) return [];
  const opfXml = await zip.file(opfPath)?.async('string');
  if (!opfXml) return [];
  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : `${path.posix.dirname(opfPath)}/`;

  const manifest = new Map<string, string>();
  for (const m of opfXml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = m[0];
    const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (id && href) manifest.set(id, href);
  }
  const spineHrefs: string[] = [];
  for (const m of opfXml.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = /\bidref\s*=\s*["']([^"']+)["']/i.exec(m[0])?.[1];
    const href = idref ? manifest.get(idref) : undefined;
    if (href) spineHrefs.push(href);
  }

  const parts: Array<{ text: string; location: string; label: string }> = [];
  for (let i = 0; i < spineHrefs.length && parts.length < MAX_PARTS_PER_BOOK; i++) {
    const href = spineHrefs[i]!;
    const entryPath = path.posix.normalize(opfDir + decodeURIComponent(href)).replace(/^\/+/, '');
    const entry = zip.file(entryPath);
    if (!entry || entry.dir) continue;
    const html = await entry.async('string');
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, ' ').trim();
    const plain = stripHtmlToPlainText(html);
    if (!plain) continue;
    const label = (title || `章节 ${i + 1}`).slice(0, 120);
    for (const chunk of splitUtf8Chunks(plain, MAX_PART_UTF8_BYTES)) {
      if (parts.length >= MAX_PARTS_PER_BOOK) break;
      parts.push({ text: chunk, location: href, label });
    }
  }
  return parts;
}

export function startDesktopBackgroundBookIndexer(options: {
  service: LibraryService;
  userData: string;
  baseUrl: string;
  active: () => boolean;
}): { stop(): void } {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempted = new Set<string>();

  const runPass = async () => {
    if (stopped || running || !options.active()) return;
    running = true;
    try {
      await options.service.ready();
      const snapshot = options.service.getSnapshot();
      const indexes = snapshot.bookIndexes ?? {};
      for (const vault of snapshot.catalog.vaults) {
        if (stopped || !options.active()) return;
        const files: VaultSummary[] = options.service.files(vault.id);
        for (const file of files) {
          if (stopped || !options.active()) return;
          if (file.deleted || !file.hash || !/\.epub$/i.test(file.path)) continue;
          const identity = `${vault.id}:${file.hash}`;
          if (indexes[identity]?.complete || attempted.has(identity)) continue;
          attempted.add(identity);
          const diskPath = await resolveBookFileOnDisk(
            options.userData,
            options.baseUrl,
            vault.id,
            { path: file.path, revision: file.revision, hash: file.hash, size: file.size },
            false,
          );
          if (!diskPath || stopped || !options.active()) continue;
          try {
            const parts = await extractEpubParts(diskPath);
            const existingCount = indexes[identity]?.count ?? 0;
            for (let pos = existingCount; pos < parts.length; pos++) {
              if (stopped || !options.active()) return;
              await options.service.indexBookPart(vault.id, file, pos, parts[pos]!);
              // Yield between parts so Main event loop stays responsive.
              await new Promise((resolve) => setTimeout(resolve, 15));
            }
            if (!stopped && options.active()) {
              await options.service.completeBookIndex(vault.id, file, parts.length);
            }
          } catch (err) {
            log.debug('background epub index skipped', { path: file.path, error: err instanceof Error ? err.message : String(err) });
          }
        }
      }
    } catch {
      // Best-effort background indexing never disrupts app startup.
    } finally {
      running = false;
    }
  };

  const schedule = (delayMs = 5000) => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void runPass();
    }, delayMs);
  };

  const unsubscribe = options.service.subscribe(() => schedule(4000));
  schedule(6000);

  return {
    stop() {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = undefined; }
      unsubscribe();
    },
  };
}
