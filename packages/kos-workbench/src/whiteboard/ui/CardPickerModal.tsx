import { useEffect, useMemo, useRef, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { CARD_KIND_LABEL, cardsFromFiles } from '../../cards/model';
import { displayTitle } from '../../documents';
import { t } from '../../messages';
import { Icon } from '../../ui/Icons';

export function CardPickerModal({
  files,
  placedPaths,
  onPickCard,
  onCreateCard,
  onClose,
}: {
  files: VaultSummary[];
  placedPaths: ReadonlySet<string>;
  onPickCard(file: VaultSummary): void;
  onCreateCard(title: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const panelRef = useRef<HTMLDivElement>(null);

  const cards = useMemo(() => cardsFromFiles(files), [files]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? cards.filter(c => c.title.toLowerCase().includes(q) || c.tags.some(tag => tag.toLowerCase().includes(q)))
      : cards;
    return list.slice(0, 12);
  }, [cards, query]);

  const trimmed = query.trim();
  const showCreateOption = trimmed.length > 0;
  const totalOptions = filtered.length + (showCreateOption ? 1 : 0);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as globalThis.Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const chooseIndex = (idx: number) => {
    if (idx < filtered.length) {
      onPickCard(filtered[idx].file);
    } else if (showCreateOption) {
      onCreateCard(trimmed);
    }
  };

  return (
    <div
      ref={panelRef}
      className="board-card-picker"
      role="dialog"
      aria-label="插入或新建知识卡片"
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      <div className="picker-search-row">
        <Icon name="search" width={15} height={15} />
        <input
          autoFocus
          aria-label="搜索知识卡片或输入标题新建"
          placeholder="搜索笔记、摘录、资料，或直接输入标题新建卡片…"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown' && totalOptions > 0) {
              event.preventDefault();
              setActiveIdx(i => (i + 1) % totalOptions);
            } else if (event.key === 'ArrowUp' && totalOptions > 0) {
              event.preventDefault();
              setActiveIdx(i => (i - 1 + totalOptions) % totalOptions);
            } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (event.shiftKey && showCreateOption) onCreateCard(trimmed);
              else if (totalOptions > 0) chooseIndex(activeIdx);
            }
          }}
        />
        <kbd>ESC</kbd>
      </div>

      <div className="picker-list" role="listbox">
        {filtered.map((card, idx) => {
          const onBoard = placedPaths.has(card.file.path);
          return (
            <button
              key={card.file.path}
              type="button"
              role="option"
              aria-selected={idx === activeIdx}
              className={idx === activeIdx ? 'is-active' : undefined}
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => onPickCard(card.file)}
            >
              <span className="picker-card-title">{displayTitle(card.file)}</span>
              <span className="picker-card-meta">
                {onBoard && <span className="picker-badge-placed">{t('onBoard')}</span>}
                <span>{t(CARD_KIND_LABEL[card.kind])}</span>
              </span>
            </button>
          );
        })}

        {showCreateOption && (
          <button
            type="button"
            role="option"
            aria-selected={activeIdx === filtered.length}
            className={`picker-create-row${activeIdx === filtered.length ? ' is-active' : ''}`}
            onMouseEnter={() => setActiveIdx(filtered.length)}
            onClick={() => onCreateCard(trimmed)}
          >
            <Icon name="plus" width={14} height={14} />
            <span>新建笔记卡片「{trimmed}」并放到画布</span>
          </button>
        )}

        {totalOptions === 0 && (
          <p className="picker-empty">输入关键词搜索卡片库，或直接输入新标题创建卡片</p>
        )}
      </div>
    </div>
  );
}
