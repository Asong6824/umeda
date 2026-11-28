import { useEffect, useMemo, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { LibraryModel } from '../library/model';
import { collectHighlights, type HighlightCollection, type HighlightItem } from '../cards/highlights';
import { t } from '../messages';

type Filter = 'all' | 'human' | 'ai';
/** Read on open only; marks and resource-note entries from every source, grouped by source. */
export function HighlightsView({ store, vaultId, open, query }: { store: LibraryModel; vaultId: string; open(file: VaultSummary, location?: string): void; query: string }) {
  const [data, setData] = useState<HighlightCollection | null>(null), [failed, setFailed] = useState(false), [filter, setFilter] = useState<Filter>('all');
  useEffect(() => {
    let alive = true; setData(null); setFailed(false);
    void collectHighlights(store, vaultId).then(value => { if (alive) setData(value); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [store, vaultId]);
  const groups = useMemo(() => {
    const term = query.trim().toLocaleLowerCase(), map = new Map<string, HighlightItem[]>();
    for (const item of data?.items ?? []) {
      if (filter !== 'all' && item.by !== filter) continue;
      if (term && !`${item.text} ${item.note} ${item.sourceTitle}`.toLocaleLowerCase().includes(term)) continue;
      const key = item.source?.path ?? item.sourceTitle;
      map.set(key, [...(map.get(key) ?? []), item]);
    }
    return [...map.values()];
  }, [data, filter, query]);
  const go = (item: HighlightItem) => {
    if (item.origin === 'note' && item.noteFile) open(item.noteFile);
    else if (item.source) open(item.source, item.location ? (item.source.path.endsWith('.md') ? `annotation:${item.key.slice(5)}` : item.location) : undefined);
  };
  if (failed) return <p className="empty">{t('readError')}</p>;
  if (!data) return <p className="empty">{t('processing')}</p>;
  return <div className="highlights">
    <div className="knowledge-tags">{(['all', 'human', 'ai'] as const).map(value => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{t(value === 'all' ? 'all' : value === 'human' ? 'entryByOwner' : 'entryByAi')}</button>)}</div>
    {!groups.length && <p className="empty">{t('highlightsEmpty')}</p>}
    {groups.map(items => <section key={items[0].source?.path ?? items[0].sourceTitle} className="highlight-group">
      <h3>{items[0].sourceTitle} · {items.length}</h3>
      {items.map(item => <button key={item.key} className="highlight-item" data-color={item.color ?? undefined} onClick={() => go(item)}>
        <span>{item.text.replace(/^>\s?/gm, '')}</span>
        {item.note && <small>{item.note}</small>}
        <small>{t(item.by === 'ai' ? 'entryByAi' : item.origin === 'note' ? 'entryInNote' : 'entryByOwner')}{item.label ? ` · ${item.label}` : ''}</small>
      </button>)}
    </section>)}
    {data.unreadable > 0 && <small>{t('highlightsUnreadable').replace('{count}', String(data.unreadable))}</small>}
  </div>;
}
