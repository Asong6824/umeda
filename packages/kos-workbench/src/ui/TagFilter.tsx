import { useEffect, useId, useRef, useState } from 'react';
import { t, tf } from '../messages';

/** Tag discovery is local UI state, independent of card/full-text search and storage. */
export function TagFilter({ tags, selected, choose }: { tags: string[]; selected: string; choose(tag: string): void }) {
  const [query, setQuery] = useState(''), [limit, setLimit] = useState(12);
  const optionsId = useId();
  const selectedControl = useRef<HTMLButtonElement>(null), allControl = useRef<HTMLButtonElement>(null), restoreFocus = useRef(false);
  const searchControl = useRef<HTMLInputElement>(null);
  const optionGroup = useRef<HTMLDivElement>(null), nextOption = useRef<number | null>(null);
  useEffect(() => setLimit(12), [query]);
  useEffect(() => { if (restoreFocus.current) { (selected ? selectedControl : allControl).current?.focus(); restoreFocus.current = false; } }, [selected]);
  useEffect(() => { if (nextOption.current != null) { optionGroup.current?.querySelectorAll('button')[nextOption.current]?.focus(); nextOption.current = null; } }, [limit]);
  const filtered = tags.filter(tag => tag.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const matching = filtered.filter(tag => tag !== selected);
  const select = (tag: string) => { restoreFocus.current = true; choose(tag); };
  return <section className="knowledge-tags" aria-label={t('tagsView')}>
    <div className="knowledge-tags-search"><input ref={searchControl} type="search" aria-label={t('searchTags')} placeholder={t('searchTags')} value={query} onChange={event => setQuery(event.target.value)} />
      {query && <button onClick={() => { setQuery(''); searchControl.current?.focus(); }}>{t('clearTagSearch')}</button>}</div>
    <div className="knowledge-tags-selection" role="group" aria-label={t('tagFilter')}>
      <button ref={allControl} aria-pressed={!selected} onClick={() => select('')}>{t('all')}</button>
      {selected && <button ref={selectedControl} aria-pressed="true" onClick={() => select('')} title={selected}><span>{selected}</span></button>}
    </div>
    <div ref={optionGroup} className="knowledge-tags-options" id={optionsId} role="group" aria-label={t('tagsView')}>
      {matching.slice(0, limit).map(tag => <button key={tag} aria-pressed="false" onClick={() => select(tag)} title={tag}><span>{tag}</span></button>)}
    </div>
    {query && !filtered.length && <p role="status">{t('noMatchingTags')}</p>}
    {limit < matching.length && <button className="knowledge-tags-more" aria-controls={optionsId} onClick={() => { nextOption.current = limit; setLimit(value => value + 12); }}>{t('loadMoreTags')}</button>}
    <small role="status">{tf('tagsShown', { n: Math.min(limit, matching.length), total: matching.length })}</small>
  </section>;
}
