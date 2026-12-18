import { useMemo, useRef, useState, type TextareaHTMLAttributes } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { CARD_KIND_LABEL, cardsFromFiles, isWhiteboard } from '../cards/model';
import { displayTitle } from '../documents';
import { mentionLink } from '../cards/links';
import { t } from '../messages';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string; onValueChange(value: string): void; files(): VaultSummary[];
};
/** Typing `@` or `[[` suggests cards/materials/boards; choosing one inserts a wikilink. */
export function MentionTextarea({ value, onValueChange, files, onKeyDown, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<{ start: number; end: number; text: string } | null>(null), [active, setActive] = useState(0);
  const matches = useMemo(() => {
    if (!query) return [];
    const term = query.text.toLocaleLowerCase();
    const all = files();
    const items: Array<{ file: VaultSummary; title: string; kindLabel: string }> = [];
    for (const card of cardsFromFiles(all)) {
      if (term && !`${card.title} ${card.file.path} ${(card.file.aliases ?? []).join(' ')}`.toLocaleLowerCase().includes(term)) continue;
      items.push({ file: card.file, title: card.title, kindLabel: t(CARD_KIND_LABEL[card.kind]) });
    }
    for (const file of all) {
      if (file.deleted || !isWhiteboard(file)) continue;
      const title = displayTitle(file);
      if (term && !`${title} ${file.path}`.toLocaleLowerCase().includes(term)) continue;
      items.push({ file, title, kindLabel: t('whiteboards') });
    }
    return items.slice(0, 8);
  }, [query, files]);
  const detect = (text: string, caret: number) => {
    const before = text.slice(0, caret);
    const wiki = /\[\[([^[\]\n]{0,60})$/.exec(before);
    if (wiki) { setQuery({ start: caret - wiki[0].length, end: caret, text: wiki[1] }); setActive(0); return; }
    const match = /(^|\s)@([^\s@[\]]{0,40})$/.exec(before);
    setQuery(match ? { start: caret - match[2].length - 1, end: caret, text: match[2] } : null); setActive(0);
  };
  const choose = (file: VaultSummary) => {
    if (!query) return;
    const link = mentionLink(file);
    onValueChange(`${value.slice(0, query.start)}${link}${value.slice(query.end)}`); setQuery(null);
    requestAnimationFrame(() => { const at = query.start + link.length; ref.current?.focus(); ref.current?.setSelectionRange(at, at); });
  };
  return <div className="mention-field">
    <textarea ref={ref} {...rest} value={value}
      onChange={event => { onValueChange(event.target.value); detect(event.target.value, event.target.selectionStart); }}
      onBlur={() => setTimeout(() => setQuery(null), 150)}
      onKeyDown={event => {
        if (query && matches.length) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(index => (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length); return; }
          if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(matches[active].file); return; }
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setQuery(null); return; }
        }
        onKeyDown?.(event);
      }} />
    {query && <div className="mention-menu" role="listbox" aria-label={t('mentionCard')}>
      {matches.length ? matches.map((item, index) => <button key={item.file.path} type="button" role="option" aria-selected={index === active}
        onPointerDown={event => { event.preventDefault(); choose(item.file); }}><span>{item.title}</span><small>{item.kindLabel}</small></button>)
        : <small>{t('mentionNoMatch')}</small>}
    </div>}
  </div>;
}
