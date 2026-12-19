import { useEffect, useMemo, useRef, useState } from 'react';
import type { VaultSummary } from '@cindy/device-link';
import { resolveCard } from '../../cards/model';
import { displayTitle } from '../../documents';
import { Icon } from '../../ui/Icons';
import type { SceneEdge, SceneNode } from '../engine/types';

export interface CanvasSearchMatch {
  kind: 'node' | 'edge';
  id: string;
  label: string;
}

export function searchBoardElements(
  query: string,
  nodes: readonly SceneNode[],
  edges: readonly SceneEdge[],
  files: VaultSummary[],
): CanvasSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const matches: CanvasSearchMatch[] = [];

  for (const node of nodes) {
    if (node.kind === 'pen') continue;
    let label = '';
    if (node.kind === 'card' && node.card) {
      const file = resolveCard(node.card, files);
      label = file ? displayTitle(file) : node.card.path;
    } else {
      label = (node.text ?? '').trim();
    }
    if (!label) continue;
    if (label.toLowerCase().includes(needle)) {
      matches.push({ kind: 'node', id: node.id, label });
    }
  }

  for (const edge of edges) {
    const label = (edge.label ?? '').trim();
    if (label && label.toLowerCase().includes(needle)) {
      matches.push({ kind: 'edge', id: edge.id, label });
    }
  }

  return matches;
}

export function CanvasSearch({
  nodes,
  edges,
  files,
  onFocusMatch,
  onClose,
}: {
  nodes: readonly SceneNode[];
  edges: readonly SceneEdge[];
  files: VaultSummary[];
  onFocusMatch(match: CanvasSearchMatch): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => searchBoardElements(query, nodes, edges, files), [query, nodes, edges, files]);
  const safeIndex = matches.length > 0 ? ((activeIndex % matches.length) + matches.length) % matches.length : 0;

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    setActiveIndex(0);
    if (matches.length > 0) onFocusMatch(matches[0]);
  }, [query]);

  const step = (delta: number) => {
    if (matches.length === 0) return;
    const next = ((safeIndex + delta) % matches.length + matches.length) % matches.length;
    setActiveIndex(next);
    onFocusMatch(matches[next]);
  };

  return (
    <div
      className="board-canvas-search"
      role="search"
      aria-label="画布内搜索"
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      <Icon name="search" width={14} height={14} />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder="搜索当前画布卡片、文本或连线…"
        aria-label="搜索当前画布元素"
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
        }}
      />
      {query.trim() && (
        <span className="canvas-search-count" aria-live="polite">
          {matches.length > 0 ? `${safeIndex + 1} / ${matches.length}` : '0'}
        </span>
      )}
      <button type="button" className="canvas-search-nav" title="上一个 (⇧Enter)" aria-label="上一个匹配" disabled={matches.length === 0} onClick={() => step(-1)}>
        ↑
      </button>
      <button type="button" className="canvas-search-nav" title="下一个 (Enter)" aria-label="下一个匹配" disabled={matches.length === 0} onClick={() => step(1)}>
        ↓
      </button>
      <button type="button" className="canvas-search-nav" title="关闭 (Esc)" aria-label="关闭搜索" onClick={onClose}>
        <Icon name="close" width={13} height={13} />
      </button>
    </div>
  );
}
