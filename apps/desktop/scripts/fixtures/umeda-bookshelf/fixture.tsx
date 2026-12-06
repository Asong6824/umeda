import { Routes, Route, useNavigate } from 'react-router-dom';
import { mountPage } from '../../ui-page/harness';
import { BookshelfPage } from '../../../src/renderer/features/kos/KosPage';
import { KosNavEntry } from '../../../src/renderer/features/kos/KosNavEntry';
import { fixture } from '../../../../../packages/kos-workbench/scripts/fixture';
import { samplePdf, sampleEpub } from '../../../../../packages/kos-workbench/scripts/reader-fixtures';
import { LibraryService } from '@cindy/kos-workbench/library/service';
import { dispatchLibrary } from '@cindy/kos-workbench/library/rpc';
import { readerIdentity } from '../../../../../packages/kos-workbench/src/reader/identity';
import { getDraft } from '../../../src/renderer/lib/composerDraftStore';
import { NEW_MAKER_DRAFT_KEY } from '../../../src/renderer/features/cc-agent/newMakerDraftKeys';

function ReadingDraft() {
  const navigate = useNavigate();
  return <div className="fixture-reading-draft" style={{ padding: 24, whiteSpace: 'pre-wrap', overflow: 'auto' }}><button onClick={() => navigate(-1)}>Return to bookshelf</button><pre>{JSON.stringify(getDraft(NEW_MAKER_DRAFT_KEY))}</pre></div>;
}

void mountPage({
  route: '/bookshelf',
  host: ctx => {
    const data = fixture(), service = new LibraryService(data.host);
    // Integration-only faults: real edits still traverse the production RPC and
    // service. A deferred reply / lost receipt must not discard or double-save a draft.
    const faults = { mode: '', edits: 0, release: null as (() => void) | null };
    Object.assign(window, { __bookshelfFixture: faults });
    const ready = (async () => {
      await data.initialize();
      if (ctx.case !== 'empty') {
        await data.seed('books/Portable reading.pdf', samplePdf());
        await data.seed('books/Continuous reading.epub', await sampleEpub(ctx.case === 'cached-covers' || ctx.case === 'categories'));
        const extra = samplePdf(); extra[extra.length - 1] = 32; // Distinct valid bytes: this book is not cached with the first PDF.
        await data.seed('books/A longer book title for checking the shelf layout and wrapping.pdf', extra);
        await data.seed('cards/Not a book.md', '# Not a book');
      }
      if (ctx.case === 'error') data.setOffline(true);
      await service.initialize();
      if (ctx.case === 'cached-covers' || ctx.case === 'categories') {
        for (const file of service.files('notes').filter(file => file.path.endsWith('Portable reading.pdf') || file.path.endsWith('Continuous reading.epub')))
          await service.readBytes('notes', file);
      }
      if (ctx.case === 'categories') {
        for (const [id, name] of [['ai', 'AI'], ['papers', 'Research papers'], ['literature', 'Literature and long-form reading across disciplines'], ['history', 'History and society'], ['science', 'Science and engineering'], ['reference', 'Reference handbooks']])
          await service.editBookshelf({ action: 'create', id, name });
        for (const book of service.files('notes').filter(file => /Portable reading.pdf|Continuous reading.epub/.test(file.path)))
          await service.editBookshelf({ action: 'classify', bookId: `notes:${book.documentId ?? book.path}`, add: book.path.endsWith('.pdf') ? ['ai', 'papers'] : ['literature'], remove: [] });
        await service.refresh();
        // Mixed optional metadata: this classified book is also available offline,
        // while its neighbors have a category only or neither optional label.
        await service.pinOffline('notes', 'books/Portable reading.pdf');
        await service.syncOffline();
      }
      if (ctx.case === 'default') {
        await service.pinOffline('notes', 'books/Portable reading.pdf');
        await service.syncOffline();
        await service.pinOffline('notes', 'books/Continuous reading.epub');
        await service.syncOffline();
      }
      if (ctx.case === 'default') {
        const file = service.files('notes').find(file => file.path.endsWith('Portable reading.pdf'))!;
        const identity = readerIdentity('notes', file);
        const annotation = { id: 'synthetic-mark', sourcePath: file.path, documentPath: file.path, extractPath: identity.readingPath,
          kind: 'pdf', location: 'page:1', positionLabel: 'p.1', text: 'Highlight this sentence and keep the note.', note: 'Keep this idea with the original source.',
          color: 'yellow', anchor: { format: 'pdf', page: 1, rects: [], quote: 'Highlight this sentence and keep the note.' }, createdAt: '2026-12-06T00:00:00Z', updatedAt: '2026-12-06T00:00:00Z' };
        await service.savePreference(identity.recordKey, { version: 1, path: file.path, documentHash: file.hash,
          annotations: [annotation], deleted: {}, progress: { kind: 'pdf', location: 'page:1', progress: .3, updatedAt: '2026-12-06T00:00:00Z' } });
      }
    })();
    return { kosLibrary: { available: async () => true, onState: (listener: (snapshot: unknown) => void) => service.subscribe(() => listener(service.getSnapshot())), call: async (input: unknown) => {
      await ready;
      const editing = (input as { command?: string })?.command === 'editBookshelf';
      const mode = editing ? faults.mode : ''; if (editing) { faults.edits++; faults.mode = ''; }
      if (mode === 'hold') await new Promise<void>(resolve => { faults.release = resolve; });
      if (mode === 'reject') throw new Error('SYNTHETIC_SAVE_FAILURE');
      const result = await dispatchLibrary(service, input);
      if (mode === 'lost') throw new Error('SYNTHETIC_LOST_RECEIPT');
      return { ok: true, result };
    } } };
  },
  render: () => <div style={{ display: 'flex', width: '100%', height: '100%' }}><aside style={{ width: 180, flexShrink: 0, paddingTop: 20 }}><KosNavEntry /><KosNavEntry bookshelf /></aside><Routes><Route path="/bookshelf" element={<BookshelfPage />} /><Route path="/cc-agent/new" element={<ReadingDraft />} /></Routes></div>,
});
