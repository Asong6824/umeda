import { useEffect, useMemo, useRef, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { displayTitle } from '../../documents';
import { cardsFromFiles } from '../../cards/model';
import { Icon } from '../../ui/Icons';
import type { QuickDropPrompt } from '../engine/types';

export function QuickCreateMenu({
  prompt,
  files,
  bounds,
  onCreateText,
  onCreateSticky,
  onCreateShape,
  onCreateNewCard,
  onLinkExistingCard,
  onDismiss,
}: {
  prompt: QuickDropPrompt;
  files: VaultSummary[];
  bounds: { width: number; height: number };
  onCreateText(): void;
  onCreateSticky(): void;
  onCreateShape(): void;
  onCreateNewCard(title: string): void;
  onLinkExistingCard(file: VaultSummary): void;
  onDismiss(): void;
}) {
  const [mode, setMode] = useState<'root' | 'link' | 'newCard'>('root');
  const [query, setQuery] = useState('');
  const [cardTitle, setCardTitle] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as globalThis.Node)) onDismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onDismiss]);

  const cards = useMemo(() => cardsFromFiles(files), [files]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? cards.filter(c => c.title.toLowerCase().includes(q) || c.tags.some(tag => tag.toLowerCase().includes(q)))
      : cards;
    return list.slice(0, 8);
  }, [cards, query]);

  const left = Math.min(Math.max(12, prompt.screenPos.x), Math.max(12, bounds.width - 248));
  const top = Math.min(Math.max(12, prompt.screenPos.y), Math.max(12, bounds.height - 260));

  return (
    <div
      ref={ref}
      className="board-quick-menu"
      role="dialog"
      aria-label="创建关联节点"
      style={{ left: `${left}px`, top: `${top}px` }}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      {mode === 'root' && <>
        <div className="quick-menu-title">连接新节点</div>
        <button type="button" onClick={onCreateText}>
          <Icon name="note" width={14} height={14} />
          <span>纯文本想法</span>
        </button>
        <button type="button" onClick={onCreateSticky}>
          <Icon name="edit" width={14} height={14} />
          <span>便签</span>
        </button>
        <button type="button" onClick={onCreateShape}>
          <Icon name="frame" width={14} height={14} />
          <span>流程图形</span>
        </button>
        <span className="fbar-menu-sep" />
        <button type="button" onClick={() => setMode('newCard')}>
          <Icon name="plus" width={14} height={14} />
          <span>新建笔记卡片…</span>
        </button>
        <button type="button" onClick={() => setMode('link')}>
          <Icon name="cards" width={14} height={14} />
          <span>关联卡片库已有卡…</span>
        </button>
      </>}

      {mode === 'newCard' && (
        <form
          className="quick-menu-form"
          onSubmit={event => {
            event.preventDefault();
            const title = cardTitle.trim();
            if (!title) return;
            onCreateNewCard(title);
          }}
        >
          <div className="quick-menu-head">
            <button type="button" className="quick-menu-back" onClick={() => setMode('root')}>←</button>
            <span>新建关联笔记卡</span>
          </div>
          <input
            autoFocus
            placeholder="输入卡片标题…"
            value={cardTitle}
            maxLength={120}
            onChange={event => setCardTitle(event.target.value)}
          />
          <button type="submit" className="primary" disabled={!cardTitle.trim()}>创建并连接</button>
        </form>
      )}

      {mode === 'link' && (
        <div className="quick-menu-link">
          <div className="quick-menu-head">
            <button type="button" className="quick-menu-back" onClick={() => setMode('root')}>←</button>
            <span>关联已有卡片</span>
          </div>
          <input
            autoFocus
            placeholder="搜索卡片标题或标签…"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
          <div className="quick-menu-list">
            {filtered.length === 0 ? (
              <p className="quick-menu-empty">没有匹配的卡片</p>
            ) : filtered.map(card => (
              <button key={card.file.path} type="button" onClick={() => onLinkExistingCard(card.file)}>
                <span className="quick-menu-card-title">{displayTitle(card.file)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
