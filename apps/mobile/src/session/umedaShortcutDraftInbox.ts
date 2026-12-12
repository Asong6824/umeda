import { Directory, File, Paths } from 'expo-file-system';
import { stageIncomingShareBatch } from './incomingShare';

const MAX_FILE_BYTES = 400 * 1024; // JSON escaping can expand the 60 KiB text.
const DRAFT_FILENAME = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json$/;
const RETENTION_MS = 24 * 60 * 60_000;

function parseShortcutDraft(payload: unknown) {
  if (!payload || typeof payload !== 'object') return null;
  const { version, text } = payload as { version?: unknown; text?: unknown };
  // v1 included a task link. The recording is still usable in the chooser.
  if ((version !== 1 && version !== 2 && version !== 3) || typeof text !== 'string' || text.length > 60 * 1024) return null;
  const trimmed = text.trim();
  return trimmed ? { text: trimmed, run: version === 3 } : null;
}

export function watchUmedaShortcutDrafts(onError: () => void) {
  const directory = new Directory(Paths.cache, 'umeda-shortcut-drafts');
  directory.create({ idempotent: true });
  let stagedFile: string | undefined;
  const refresh = () => {
    try {
      const ordered = directory.list().filter((file): file is File => file instanceof File && DRAFT_FILENAME.test(file.name))
        .map(file => ({ file, timestamp: file.lastModified ?? 0 }))
        .sort((a, b) => b.timestamp - a.timestamp || a.file.name.localeCompare(b.file.name));
      for (const [index, { file, timestamp }] of ordered.entries()) {
        if (file.name === stagedFile) return;
        if (timestamp && Date.now() - timestamp > RETENTION_MS) { file.delete(); continue; }
        // Expo reports zero size when a protected file cannot be read.
        const size = file.size;
        if (!size) return;
        let draft: ReturnType<typeof parseShortcutDraft> = null;
        if (size <= MAX_FILE_BYTES) {
          const raw = file.textSync();
          try { draft = parseShortcutDraft(JSON.parse(raw)); } catch { /* Invalid handoff. */ }
        }
        if (!draft) { file.delete(); onError(); continue; }
        // Keep only the latest recording, including across app launches.
        for (const older of ordered.slice(index + 1)) {
          if (older.file.exists) older.file.delete();
        }
        const batch = stageIncomingShareBatch([{
          shareType: 'text', value: draft.text, contentUri: null, contentType: 'text',
          contentMimeType: null, originalName: null, contentSize: null,
        }], () => { if (file.exists) file.delete(); }, 'shortcut:' + file.name, draft.run ? 'shortcut-run' : 'shortcut', timestamp || undefined);
        if (batch) stagedFile = file.name;
        return;
      }
    } catch {
      // Protected files can be temporarily inaccessible during a lock transition.
      // Preserve them for a later scan.
    }
  };
  const watcher = directory.watch(refresh);
  refresh();
  return { refresh, remove: () => watcher.remove() };
}
