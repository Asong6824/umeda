import { useEffect, useMemo, useRef, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { CardRepository } from '../cards/repository';
import { needsReview } from '../cards/model';
import { splitMarkdown } from '../documents';
import { readerIdentity } from '../reader/identity';
import { beforeLeave } from '../host';
import { t } from '../messages';
import { LiveMarkdownEditor } from './LiveMarkdownEditor';

type Draft = { text: string; baseRevision: number };
/** Body-only editing on the canvas. Drafts share the reader's key, so either surface restores them. */
export function CardEditor({ store, vaultId, file, done, review, notice }: {
  store: LibraryModel; vaultId: string; file: VaultSummary; done(): void; review(): void; notice(message: string): void;
}) {
  const repository = useMemo(() => new CardRepository(store, vaultId), [store, vaultId]);
  const { draftKey } = readerIdentity(vaultId, file);
  const [draft, setDraft] = useState<Draft | null>(null), [busy, setBusy] = useState(false);
  const current = useRef<{ draft: Draft | null; original: string }>({ draft: null, original: '' }), lock = useRef(false);
  const persist = () => {
    const value = current.current.draft;
    if (!value) return Promise.resolve();
    return store.savePreference(draftKey, value.text === current.current.original ? null : value);
  };
  useEffect(() => {
    let alive = true;
    void (async () => {
      const text = await repository.readCurrentText(file);
      // Saving an AI card accepts it, so pending AI content is settled in the reader's comparison view.
      if (needsReview(text)) { if (alive) review(); return; }
      const saved = await store.preference<Draft | null>(draftKey, null);
      const base = file.revision === 0 ? store.files(vaultId).find(item => item.path === file.path)?.revision ?? 0 : file.revision;
      const value = saved ?? { text, baseRevision: base };
      if (!alive) return;
      current.current = { draft: value, original: text }; setDraft(value);
      if (saved) notice(t('draftRestored'));
    })().catch(() => { if (alive) { notice(t('readError')); done(); } });
    return () => { alive = false; void persist().catch(() => notice(t('saveError'))); };
  }, [repository, file.path]);
  useEffect(() => beforeLeave(persist), [repository, file.path]);
  useEffect(() => {
    if (!draft) return;
    const timer = setTimeout(() => { void persist().catch(() => notice(t('saveError'))); }, 300);
    return () => clearTimeout(timer);
  }, [draft]);
  const change = (body: string) => {
    const value = current.current.draft; if (!value) return;
    const parts = splitMarkdown(value.text);
    const next = { ...value, text: parts.frontmatter ? `${parts.prefix}${parts.frontmatter}${parts.suffix}${body}` : body };
    current.current.draft = next; setDraft(next);
  };
  const finish = async () => {
    const value = current.current.draft;
    if (!value || lock.current) return;
    lock.current = true; setBusy(true);
    try {
      if (value.text !== current.current.original) { await repository.saveEdit(file, value.baseRevision, value.text); notice(t('saved')); }
      current.current.draft = null; await store.savePreference(draftKey, null); done();
    } catch (error) { notice(error instanceof Error ? error.message : t('saveError')); }
    finally { lock.current = false; setBusy(false); }
  };
  const discard = async () => {
    if (lock.current) return;
    current.current.draft = null;
    try { await store.savePreference(draftKey, null); } catch { notice(t('saveError')); }
    done();
  };
  if (!draft) return <small className="card-inline-editor">{t('processing')}</small>;
  return <div className="card-inline-editor nodrag nowheel nopan">
    <LiveMarkdownEditor compact autoFocus ariaLabel={t('editCard')} files={() => store.files(vaultId)} currentPath={file.path} value={splitMarkdown(draft.text).body} disabled={busy}
      onValueChange={change}
      onKeyDown={event => { if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) { event.preventDefault(); void finish(); } }} />
    <div className="card-node-actions"><button disabled={busy} onClick={() => void discard()}>{t('discardChanges')}</button><button className="primary" disabled={busy} onClick={() => void finish()}>{t('doneEditing')}</button></div>
  </div>;
}
