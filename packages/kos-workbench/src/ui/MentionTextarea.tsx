import { useMemo, useRef, useState, type TextareaHTMLAttributes } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { cardsFromFiles } from '../cards/model';
import { mentionLink } from '../cards/links';
import { t } from '../messages';

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string; onValueChange(value: string): void; files(): VaultSummary[];
};
/** Typing `@` after a space or line start suggests cards; choosing one inserts a wikilink. */
export function MentionTextarea({ value, onValueChange, files, onKeyDown, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState<{ start: number; text: string } | null>(null), [active, setActive] = useState(0);
  const matches = useMemo(() => {
    if (!query) return [];
    const term = query.text.toLocaleLowerCase();
    return cardsFromFiles(files()).filter(card => /\.md$/i.test(card.file.path) && (!term || card.title.toLocaleLowerCase().includes(term))).slice(0, 8);
  }, [query, files]);
  const detect = (text: string, caret: number) => {
    const match = /(^|\s)@([^\s@[\]]{0,40})$/.exec(text.slice(0, caret));
    setQuery(match ? { start: caret - match[2].length - 1, text: match[2] } : null); setActive(0);
  };
  const choose = (file: VaultSummary) => {
    if (!query) return;
    const caret = query.start + 1 + query.text.length, link = mentionLink(file);
    onValueChange(`${value.slice(0, query.start)}${link}${value.slice(caret)}`); setQuery(null);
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
      {matches.length ? matches.map((card, index) => <button key={card.file.path} type="button" role="option" aria-selected={index === active}
        onMouseDown={event => { event.preventDefault(); choose(card.file); }}>{card.title}</button>)
        : <small>{t('mentionNoMatch')}</small>}
    </div>}
  </div>;
}
