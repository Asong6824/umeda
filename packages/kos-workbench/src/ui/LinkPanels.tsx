import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import type { CardRepository } from '../cards/repository';
import type { BacklinkGroup, OutgoingLinksResult, UnlinkedMention } from '../cards/links';
import { displayTitle } from '../documents';
import { t, tf } from '../messages';

type SortMode = 'recent' | 'name' | 'count';

function highlightTerm(text: string, term: string): ReactNode {
  if (!term) return text;
  const idx = text.toLocaleLowerCase().indexOf(term.toLocaleLowerCase());
  if (idx < 0) return text;
  return <>
    {text.slice(0, idx)}
    <mark className="kos-link-hit">{text.slice(idx, idx + term.length)}</mark>
    {text.slice(idx + term.length)}
  </>;
}

export function BacklinksPanel({
  repository,
  selected,
  open,
  notice,
}: {
  repository: CardRepository;
  selected: VaultSummary;
  open(file: VaultSummary, location?: string): void;
  notice(message: string): void;
}) {
  const [state, setState] = useState<Awaited<ReturnType<CardRepository['backlinks']>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SortMode>('recent');
  const [showContext, setShowContext] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const [unlinked, setUnlinked] = useState<Awaited<ReturnType<CardRepository['unlinkedMentions']>> | null>(null);
  const [unlinkedFailed, setUnlinkedFailed] = useState(false);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);

  useEffect(() => {
    setState(null);
    setFailed(false);
    setUnlinked(null);
    setUnlinkedFailed(false);
    setFilter('');
  }, [selected.path]);

  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    setFailed(false);
    void repository.backlinks(selected).then(value => {
      if (alive) setState(value);
    }).catch(() => {
      if (alive) setFailed(true);
    });
    return () => { alive = false; };
  }, [repository, selected.path, selected.hash, expanded, refreshTick]);

  useEffect(() => {
    if (!expanded || !unlinkedOpen) return;
    let alive = true;
    setUnlinkedFailed(false);
    void repository.unlinkedMentions(selected).then(value => {
      if (alive) setUnlinked(value);
    }).catch(() => {
      if (alive) setUnlinkedFailed(true);
    });
    return () => { alive = false; };
  }, [repository, selected.path, selected.hash, expanded, unlinkedOpen, refreshTick]);

  const filteredGroups = useMemo<BacklinkGroup[]>(() => {
    if (!state) return [];
    const term = filter.trim().toLocaleLowerCase();
    let list = state.groups;
    if (term) {
      list = list.filter(group =>
        displayTitle(group.file).toLocaleLowerCase().includes(term)
        || group.occurrences.some(occ => occ.snippet.toLocaleLowerCase().includes(term)),
      );
    }
    return [...list].sort((a, b) => {
      if (sort === 'name') return displayTitle(a.file).localeCompare(displayTitle(b.file));
      if (sort === 'count') return b.occurrences.length - a.occurrences.length || b.file.modifiedAt - a.file.modifiedAt;
      return b.file.modifiedAt - a.file.modifiedAt;
    });
  }, [state, filter, sort]);

  const filteredUnlinked = useMemo<UnlinkedMention[]>(() => {
    if (!unlinked) return [];
    const term = filter.trim().toLocaleLowerCase();
    if (!term) return unlinked.mentions;
    return unlinked.mentions.filter(item =>
      displayTitle(item.file).toLocaleLowerCase().includes(term)
      || item.snippet.toLocaleLowerCase().includes(term),
    );
  }, [unlinked, filter]);

  const convertMention = async (mention: UnlinkedMention) => {
    const key = `${mention.file.path}:${mention.docStart}`;
    if (linkingKey) return;
    setLinkingKey(key);
    try {
      await repository.linkMention(mention.file, mention, selected);
      notice(t('mentionLinked'));
      setRefreshTick(v => v + 1);
    } catch (error) {
      notice(error instanceof Error && error.message === 'MENTION_RANGE_CHANGED' ? t('mentionLinkConflict') : t('saveError'));
      setRefreshTick(v => v + 1);
    } finally {
      setLinkingKey(null);
    }
  };

  return <details className="card-locations card-backlinks" onToggle={event => setExpanded((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>
      <span>{t('backlinks')}</span>
      {state && <span className="link-panel-count"> · {state.groups.length}{state.totalOccurrences > state.groups.length ? ` (${tf('backlinksOccurrences', { n: state.totalOccurrences })})` : ''}</span>}
    </summary>
    {failed && <p>{t('readError')}</p>}
    {expanded && !state && !failed && <p>{t('processing')}</p>}
    {state && <>
      <div className="link-panel-toolbar">
        <input
          type="search"
          className="link-panel-search"
          aria-label={t('backlinksFilter')}
          placeholder={t('backlinksFilter')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <select className="link-panel-sort" aria-label={t('backlinksSortRecent')} value={sort} onChange={e => setSort(e.target.value as SortMode)}>
          <option value="recent">{t('backlinksSortRecent')}</option>
          <option value="count">{t('backlinksSortCount')}</option>
          <option value="name">{t('backlinksSortName')}</option>
        </select>
        <button type="button" className="link-panel-toggle-ctx" onClick={() => setShowContext(v => !v)}>
          {t(showContext ? 'backlinksCollapseAll' : 'backlinksExpandAll')}
        </button>
      </div>

      {!filteredGroups.length ? <p className="link-panel-empty">{t(filter ? 'noSearchResult' : 'noBacklinks')}</p> : (
        <div className="backlink-group-list">
          {filteredGroups.map(group => (
            <div key={group.file.path} className="backlink-group">
              <button type="button" className="backlink-group-head" onClick={() => open(group.file)}>
                <strong>{displayTitle(group.file)}</strong>
                <span className="backlink-badge">{group.occurrences.length}</span>
              </button>
              {showContext && <div className="backlink-occurrences">
                {group.occurrences.map((occ, idx) => (
                  <button key={`${group.file.path}-${idx}`} type="button" className="backlink-occ" onClick={() => open(group.file)}>
                    <span className="backlink-occ-meta">
                      {occ.inFrontmatter && <em className="backlink-tag">{t('backlinksInFrontmatter')}</em>}
                      {occ.embed && <em className="backlink-tag">{t('backlinksEmbed')}</em>}
                      <span className="backlink-line">L{occ.line}</span>
                    </span>
                    <small>{highlightTerm(occ.snippet, occ.matchText)}</small>
                  </button>
                ))}
              </div>}
            </div>
          ))}
        </div>
      )}

      <details className="unlinked-mentions-box" onToggle={event => setUnlinkedOpen((event.currentTarget as HTMLDetailsElement).open)}>
        <summary>
          <span>{t('unlinkedMentions')}</span>
          {unlinked && <span className="link-panel-count"> · {unlinked.mentions.length}</span>}
        </summary>
        {unlinkedFailed && <p>{t('readError')}</p>}
        {unlinkedOpen && !unlinked && !unlinkedFailed && <p>{t('processing')}</p>}
        {unlinked && !filteredUnlinked.length && <p className="link-panel-empty">{t('noUnlinkedMentions')}</p>}
        {filteredUnlinked.length > 0 && <div className="unlinked-list">
          {filteredUnlinked.map(mention => {
            const key = `${mention.file.path}:${mention.docStart}`;
            return <div key={key} className="unlinked-row">
              <button type="button" className="unlinked-open" onClick={() => open(mention.file)}>
                <strong>{displayTitle(mention.file)} <span className="backlink-line">L{mention.line}</span></strong>
                <small>{highlightTerm(mention.snippet, mention.term)}</small>
              </button>
              <button
                type="button"
                className="unlinked-convert-btn"
                disabled={linkingKey !== null}
                onClick={() => void convertMention(mention)}
              >
                {linkingKey === key ? '…' : t('linkMentionAction')}
              </button>
            </div>;
          })}
        </div>}
      </details>

      {state.covered < state.total && (
        <small className="link-panel-coverage">
          {t('backlinksCoverage').replace('{covered}', String(state.covered)).replace('{total}', String(state.total))}
        </small>
      )}
    </>}
  </details>;
}

export function OutgoingLinksPanel({
  repository,
  selected,
  open,
  notice,
}: {
  repository: CardRepository;
  selected: VaultSummary;
  open(file: VaultSummary, location?: string): void;
  notice(message: string): void;
}) {
  const [state, setState] = useState<OutgoingLinksResult | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState<string | null>(null);

  useEffect(() => {
    setState(null);
    setFailed(false);
  }, [selected.path]);

  useEffect(() => {
    if (!expanded) return;
    let alive = true;
    setFailed(false);
    void repository.outgoingLinks(selected).then(value => {
      if (alive) setState(value);
    }).catch(() => {
      if (alive) setFailed(true);
    });
    return () => { alive = false; };
  }, [repository, selected.path, selected.hash, expanded]);

  const createUnresolved = async (reference: string, label: string) => {
    if (creating) return;
    setCreating(reference);
    try {
      const created = await repository.createLinkedNote(reference, label);
      notice(t('linkedCardCreated'));
      open(created);
    } catch {
      notice(t('saveError'));
    } finally {
      setCreating(null);
    }
  };

  const count = state ? state.resolved.length + state.unresolved.length : null;
  return <details className="card-locations card-outgoing" onToggle={event => setExpanded((event.currentTarget as HTMLDetailsElement).open)}>
    <summary>
      <span>{t('outgoingLinks')}</span>
      {count !== null && <span className="link-panel-count"> · {state!.resolved.length}{state!.unresolved.length > 0 ? ` (+${state!.unresolved.length})` : ''}</span>}
    </summary>
    {failed && <p>{t('readError')}</p>}
    {expanded && !state && !failed && <p>{t('processing')}</p>}
    {state && !state.resolved.length && !state.unresolved.length && <p className="link-panel-empty">{t('noOutgoingLinks')}</p>}
    {state && state.resolved.length > 0 && <div className="outgoing-list">
      {state.resolved.map(item => (
        <button key={item.file.path} type="button" className="outgoing-row" onClick={() => open(item.file, item.subpath ? `subpath:${item.subpath}` : undefined)}>
          <span className="kos-wikilink-icon" aria-hidden="true">↗</span>
          <span className="outgoing-title">{displayTitle(item.file)}</span>
          {item.subpath && <span className="backlink-tag">#{item.subpath}</span>}
          {item.count > 1 && <span className="backlink-badge">{item.count}</span>}
        </button>
      ))}
    </div>}
    {state && state.unresolved.length > 0 && <div className="outgoing-unresolved">
      <small className="outgoing-subhead">{t('unresolvedLinks')}</small>
      {state.unresolved.map(item => (
        <div key={item.reference} className="outgoing-unresolved-row">
          <span className="outgoing-ghost-name">{item.label}</span>
          <button type="button" className="unlinked-convert-btn" disabled={creating !== null} onClick={() => void createUnresolved(item.reference, item.label)}>
            {creating === item.reference ? '…' : t('createLinkedCard')}
          </button>
        </div>
      ))}
    </div>}
  </details>;
}
