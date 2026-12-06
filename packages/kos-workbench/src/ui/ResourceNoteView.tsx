import { useEffect, useMemo, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { CardRepository } from '../cards/repository';
import { parseResourceEntries, resourceNoteSource, type ResourceEntry } from '../cards/resourceNote';
import { resolveCard } from '../cards/model';
import { t, readingPositionLabel } from '../messages';
import { prepareReadingAiAction, type CardAiReceipt } from '../cards/actions';
import { flushBeforeLeave, uniqueId } from '../host';

const render = (text: string) => DOMPurify.sanitize(marked.parse(text, { async: false }), { FORBID_TAGS: ['script', 'iframe', 'object', 'form', 'style', 'img', 'svg'], FORBID_ATTR: ['style'], ALLOW_DATA_ATTR: false });

/** A resource note read as entries: pick one or more and split them into a card in one step. */
export function ResourceNoteView({ store, vaultId, file, files, text, onOpen, onSplit, notice }: {
  store: LibraryModel; vaultId: string; file: VaultSummary; files: VaultSummary[]; text: string;
  onOpen(file: VaultSummary, location?: string): void; onSplit(card: VaultSummary): void; notice(message: string): void;
}) {
  const entries = useMemo(() => parseResourceEntries(text), [text]);
  const source = useMemo(() => { const ref = resourceNoteSource(text); return ref ? resolveCard(ref, files) : undefined; }, [text, files]);
  const [chosen, setChosen] = useState<string[]>([]), [title, setTitle] = useState(''), [busy, setBusy] = useState(false);
  useEffect(() => { setChosen(value => value.filter(id => entries.some(entry => entry.id === id))); }, [entries]);
  const sections = useMemo(() => {
    const map = new Map<string, ResourceEntry[]>();
    for (const entry of entries) map.set(entry.section, [...(map.get(entry.section) ?? []), entry]);
    return [...map];
  }, [entries]);
  const toggle = (id: string) => setChosen(value => value.includes(id) ? value.filter(item => item !== id) : [...value, id]);
  const split = async () => {
    if (!chosen.length || !title.trim() || busy) return;
    setBusy(true);
    try {
      const card = await new CardRepository(store, vaultId).splitEntries(file, chosen, title);
      setChosen([]); setTitle(''); notice(t('splitSaved')); onSplit(card);
    } catch { notice(t('saveError')); } finally { setBusy(false); }
  };
  const fileByPath = (path: string) => files.find(item => !item.deleted && (item.path === path || item.aliases?.includes(path)));
  const askAgent = async () => {
    if (!chosen.length || busy) return;
    setBusy(true);
    try {
      const selected = entries.filter(entry => chosen.includes(entry.id));
      const request = prepareReadingAiAction(vaultId, file, { text: selected.map(entry => `${entry.by === 'ai' ? 'AI 撰写' : '主人整理'} · ${entry.label || entry.location || entry.id}\n${entry.text}`).join('\n\n'),
        location: `blocks:${selected.map(entry => entry.id).join(',')}`, positionLabel: selected.map(entry => entry.label || entry.location || entry.id).join(' · ') }, '', uniqueId(), 'resource-note');
      await flushBeforeLeave();
      const receipt = await store.host.call<CardAiReceipt>('cardAi', request);
      notice(t(receipt.disposition === 'draft' ? 'aiDraftReady' : 'aiSubmitted'));
    } catch (error) { notice(t(error instanceof Error && error.message === 'AI_CONTEXT_TOO_LARGE' ? 'readingContextLarge' : 'readingAgentFailed')); }
    finally { setBusy(false); }
  };
  return <div className="resource-note">
    {source && <button className="source-location" onClick={() => onOpen(source)}>{t('openSource')}</button>}
    {!entries.length && <p className="empty">{t('resourceNoteEmpty')}</p>}
    {sections.map(([section, list]) => <section key={section}>
      {section && <h3>{section}</h3>}
      {list.map(entry => <article key={entry.id} className={`resource-entry${chosen.includes(entry.id) ? ' chosen' : ''}`}>
        <label className="resource-entry-pick"><input type="checkbox" checked={chosen.includes(entry.id)} onChange={() => toggle(entry.id)} aria-label={t('selectEntry')} /></label>
        <div>
          <small>{t(entry.by === 'ai' ? 'entryByAi' : 'entryByOwner')}{entry.label || entry.location?.startsWith('page:') ? ` · ${readingPositionLabel(entry.label ?? '', entry.location ?? '')}` : ''}</small>
          {/* eslint-disable-next-line react/no-danger -- sanitized above */}
          <div className="resource-entry-body" dangerouslySetInnerHTML={{ __html: render(entry.text) }} />
          <div className="resource-entry-actions">
            {source && entry.location && <button onClick={() => onOpen(source, entry.location)}>{t('backToPosition')}</button>}
            {entry.splits.map(path => { const card = fileByPath(path); return card ? <button key={path} onClick={() => onOpen(card)}>{t('openSplitCard')}</button> : null; })}
          </div>
        </div>
      </article>)}
    </section>)}
    {chosen.length > 0 && <form className="resource-split" onSubmit={event => { event.preventDefault(); void split(); }}>
      <input autoFocus value={title} maxLength={160} onChange={event => setTitle(event.target.value)} placeholder={t('splitTitleHint')} aria-label={t('splitTitle')} />
      <button className="primary" disabled={busy || !title.trim()}>{t('splitToCard')} · {chosen.length}</button>
      <button type="button" disabled={busy} onClick={() => void askAgent()}>{t('askReadingAgent')} · {chosen.length}</button>
    </form>}
  </div>;
}
