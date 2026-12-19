import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../ui/Icons';
import { t, tf } from '../../messages';
import type { ShapeKind, ToolMode } from '../engine/types';

function ConnectIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="3.2" cy="12.5" r="1.7" />
      <path d="M4.9 12.5h2.3a1.8 1.8 0 0 0 1.8-1.8V5.3A1.8 1.8 0 0 1 10.8 3.5h2.2" />
      <path d="m10.8 1.7 2.4 1.8-2.4 1.8" />
    </svg>
  );
}

function StickyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 2.5h10v7.5L9.8 13.5H3V2.5Z" />
      <path d="M9.5 13.5V10H13" />
    </svg>
  );
}

function ShapeIcon({ shape }: { shape: ShapeKind }) {
  if (shape === 'diamond') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M8 2 14 8 8 14 2 8Z" /></svg>;
  }
  if (shape === 'ellipse') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><ellipse cx="8" cy="8" rx="6" ry="4.5" /></svg>;
  }
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="2.2" y="3.5" width="11.6" height="9" rx="2.4" /></svg>;
}

function PenIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.6 2.4a1.6 1.6 0 0 1 2.3 2.3L6.2 12.4l-3.3.9.9-3.3 7.8-7.6Z" />
    </svg>
  );
}

function MinimapIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <rect x="7.5" y="7" width="4.5" height="4" rx="0.8" fill="currentColor" fillOpacity="0.2" />
    </svg>
  );
}

export function BoardChrome({
  title,
  cardCount,
  sectionCount,
  saving,
  saveFailed,
  toolMode,
  activeShapeKind,
  isHand,
  zoom,
  showGrid,
  hasSelection,
  searchOpen,
  minimapOpen,
  canUndo,
  canRedo,
  canAi,
  aiBusy,
  hasRetryAi,
  onSelectTool,
  onSelectShapeKind,
  onOpenCardPicker,
  onQuickAddSection,
  onAiAction,
  onRetryAi,
  onUndo,
  onRedo,
  onZoomIn,
  onZoomOut,
  onSetZoom,
  onFitView,
  onFitSelection,
  onToggleGrid,
  onToggleSearch,
  onToggleMinimap,
}: {
  title: string;
  cardCount: number;
  sectionCount: number;
  saving: boolean;
  saveFailed: boolean;
  toolMode: ToolMode;
  activeShapeKind: ShapeKind;
  isHand: boolean;
  zoom: number;
  showGrid: boolean;
  hasSelection: boolean;
  searchOpen: boolean;
  minimapOpen: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canAi: boolean;
  aiBusy: boolean;
  hasRetryAi: boolean;
  onSelectTool(mode: ToolMode): void;
  onSelectShapeKind(shape: ShapeKind): void;
  onOpenCardPicker(): void;
  onQuickAddSection(): void;
  onAiAction(kind: 'summarize' | 'compare' | 'challenge'): void;
  onRetryAi(): void;
  onUndo(): void;
  onRedo(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onSetZoom(zoom: number): void;
  onFitView(): void;
  onFitSelection(): void;
  onToggleGrid(): void;
  onToggleSearch(): void;
  onToggleMinimap(): void;
}) {
  const [aiOpen, setAiOpen] = useState(false);
  const [shapeOpen, setShapeOpen] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const railRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<HTMLDivElement>(null);
  const helpRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!aiOpen && !shapeOpen && !zoomOpen && !helpOpen) return;
    const away = (event: PointerEvent) => {
      const target = event.target as globalThis.Node;
      if (!railRef.current?.contains(target)) {
        setAiOpen(false);
        setShapeOpen(false);
      }
      if (!zoomRef.current?.contains(target)) {
        setZoomOpen(false);
      }
      if (!helpRef.current?.contains(target)) {
        setHelpOpen(false);
      }
    };
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAiOpen(false);
        setShapeOpen(false);
        setZoomOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [aiOpen, shapeOpen, zoomOpen, helpOpen]);

  const pct = Math.round(zoom * 100);

  return <>
    {/* Top-left floating island: Title + Status */}
    <header className="board-head">
      <h1>{title}</h1>
      <div className="meta">
        <span>{tf('boardCount', { n: cardCount })}</span>
        {sectionCount > 0 && <span>{tf('sectionCount', { n: sectionCount })}</span>}
        <span role="status" className={saveFailed ? 'error' : undefined}>
          <i className={`board-status-dot${saveFailed ? ' warn' : saving ? ' live' : ''}`} aria-hidden="true" />
          {saveFailed ? t('boardSaveError') : saving ? t('processing') : t('boardSaved')}
        </span>
      </div>
    </header>

    {/* Left floating vertical tool dock (Feishu-inspired) */}
    <div ref={railRef} className="board-rail" role="toolbar" aria-label={t('whiteboards')}>
      <button type="button" className="icon-button" aria-label="选择模式" title="选择 / 框选 (V)" aria-pressed={!isHand && toolMode === 'select'} onClick={() => { setShapeOpen(false); onSelectTool('select'); }}>
        <Icon name="pointer" width={16} height={16} />
      </button>
      <button type="button" className="icon-button" aria-label="抓手模式" title="抓手平移 (H / 按住 Space)" aria-pressed={isHand} onClick={() => { setShapeOpen(false); onSelectTool('hand'); }}>
        <Icon name="hand" width={16} height={16} />
      </button>

      <span className="rail-sep" />

      <button type="button" className="icon-button" aria-label="插入知识卡片" title="搜索 / 新建知识卡片 (/)" onClick={() => { setShapeOpen(false); onOpenCardPicker(); }}>
        <Icon name="cards" width={16} height={16} />
      </button>
      <button type="button" className="icon-button" aria-label={t('addText')} title={`${t('addText')} (T · 点击或拖拉放置)`} aria-pressed={toolMode === 'text'} onClick={() => { setShapeOpen(false); onSelectTool(toolMode === 'text' ? 'select' : 'text'); }}>
        <Icon name="note" width={16} height={16} />
      </button>
      <button type="button" className="icon-button" aria-label="便签" title="便签 (S · 点击画布放置)" aria-pressed={toolMode === 'sticky'} onClick={() => { setShapeOpen(false); onSelectTool(toolMode === 'sticky' ? 'select' : 'sticky'); }}>
        <StickyIcon />
      </button>

      <div className="tool-menu">
        <button
          type="button"
          className="icon-button"
          aria-label="图形"
          title="图形 (R · 矩形 / 菱形 / 椭圆)"
          aria-pressed={toolMode === 'shape'}
          aria-expanded={shapeOpen}
          onClick={() => {
            if (toolMode !== 'shape') {
              onSelectTool('shape');
              setShapeOpen(true);
            } else {
              setShapeOpen(v => !v);
            }
          }}
        >
          <ShapeIcon shape={activeShapeKind} />
        </button>
        {shapeOpen && (
          <div className="rail-shape-pop" role="menu" aria-label="选择图形">
            {([
              { value: 'rect' as const, label: '圆角矩形' },
              { value: 'diamond' as const, label: '菱形' },
              { value: 'ellipse' as const, label: '椭圆' },
            ]).map(opt => (
              <button
                key={opt.value}
                type="button"
                role="menuitem"
                aria-checked={activeShapeKind === opt.value}
                onClick={() => { onSelectShapeKind(opt.value); setShapeOpen(false); }}
              >
                <ShapeIcon shape={opt.value} />
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <button type="button" className="icon-button" aria-label="连线" title="连线工具 (L · 从任意节点拖出)" aria-pressed={toolMode === 'connect'} onClick={() => { setShapeOpen(false); onSelectTool(toolMode === 'connect' ? 'select' : 'connect'); }}>
        <ConnectIcon />
      </button>
      <button type="button" className="icon-button" aria-label="画笔" title="自由画笔 (P)" aria-pressed={toolMode === 'pen'} onClick={() => { setShapeOpen(false); onSelectTool(toolMode === 'pen' ? 'select' : 'pen'); }}>
        <PenIcon />
      </button>
      <button type="button" className="icon-button" aria-label={t('addSection')} title={`${t('addSection')} (F)`} aria-pressed={toolMode === 'section'} onClick={() => { setShapeOpen(false); onQuickAddSection(); }}>
        <Icon name="frame" width={16} height={16} />
      </button>

      <span className="rail-sep" />

      <div className="tool-menu">
        <button type="button" className="clay icon-button" aria-label={t('aiMenu')} title={t('aiMenu')} aria-haspopup="menu" aria-expanded={aiOpen} disabled={aiBusy} onClick={() => { setShapeOpen(false); setAiOpen(v => !v); }}>
          <Icon name="spark" width={16} height={16} />
        </button>
        {aiOpen && (
          <div role="menu" aria-label={t('aiMenu')}>
            {!canAi && <small>{t('aiNeedsSelection')}</small>}
            {(['summarize', 'compare', 'challenge'] as const).map(kind => (
              <button key={kind} type="button" role="menuitem" disabled={!canAi || aiBusy} onClick={() => { setAiOpen(false); onAiAction(kind); }}>
                {t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize')}
              </button>
            ))}
          </div>
        )}
      </div>

      {hasRetryAi && (
        <button type="button" className="icon-button" title={t('retryAiSubmit')} aria-label={t('retryAiSubmit')} disabled={aiBusy} onClick={onRetryAi}>
          <Icon name="refresh" width={15} height={15} />
        </button>
      )}
    </div>

    {/* Bottom-right floating dock (Feishu layout: keeps bottom-left clean & avoids colliding with left rail) */}
    <div className="board-bottom-dock is-right">
      <div className="board-dock-pill" role="group" aria-label="历史操作">
        <button type="button" className="icon-button" aria-label={t('undo')} title={`${t('undo')} ⌘Z`} disabled={!canUndo} onClick={onUndo}>
          <Icon name="undo" width={14} height={14} />
        </button>
        <button type="button" className="icon-button" aria-label={t('redo')} title={`${t('redo')} ⇧⌘Z`} disabled={!canRedo} onClick={onRedo}>
          <Icon name="redo" width={14} height={14} />
        </button>
      </div>
      <div ref={zoomRef} className="board-dock-pill board-zoom-wrap" role="group" aria-label="视图缩放">
        <button type="button" className="icon-button" aria-label={t('zoomOut')} title={`${t('zoomOut')} ⌘-`} onClick={onZoomOut}>
          <Icon name="minus" width={14} height={14} />
        </button>
        <button type="button" className="board-zoom-pct" title="缩放比例预设 (⌘1)" aria-haspopup="menu" aria-expanded={zoomOpen} onClick={() => setZoomOpen(v => !v)}>
          {pct}%
        </button>
        <button type="button" className="icon-button" aria-label={t('zoomIn')} title={`${t('zoomIn')} ⌘+`} onClick={onZoomIn}>
          <Icon name="plus" width={14} height={14} />
        </button>
        <span className="tool-sep" />
        <button type="button" className="icon-button" aria-label={t('fitCanvas')} title={`${t('fitCanvas')} ⌘0`} onClick={onFitView}>
          <Icon name="frame" width={14} height={14} />
        </button>
        <button type="button" className="icon-button" aria-label="画布内搜索" title="画布内搜索定位 ⌘F" aria-pressed={searchOpen} onClick={onToggleSearch}>
          <Icon name="search" width={14} height={14} />
        </button>
        <button type="button" className="icon-button" aria-label="小地图" title="切换小地图总览" aria-pressed={minimapOpen} onClick={onToggleMinimap}>
          <MinimapIcon />
        </button>
        <button type="button" className="icon-button" aria-label="点阵网格" title="切换点阵网格 ⇧G" aria-pressed={showGrid} onClick={onToggleGrid}>
          <Icon name="grid" width={14} height={14} />
        </button>
        {zoomOpen && (
          <div className="board-zoom-menu" role="menu" aria-label="缩放预设">
            {[0.5, 1, 1.5, 2].map(preset => (
              <button
                key={preset}
                type="button"
                role="menuitem"
                aria-checked={Math.abs(zoom - preset) < 0.03}
                onClick={() => { onSetZoom(preset); setZoomOpen(false); }}
              >
                <span>{Math.round(preset * 100)}%</span>
                {preset === 1 && <kbd>⌘1</kbd>}
              </button>
            ))}
            <span className="fbar-menu-sep" />
            <button type="button" role="menuitem" onClick={() => { onFitView(); setZoomOpen(false); }}>
              <span>适应全部内容</span><kbd>⌘0</kbd>
            </button>
            {hasSelection && (
              <button type="button" role="menuitem" onClick={() => { onFitSelection(); setZoomOpen(false); }}>
                <span>聚焦选中项</span>
              </button>
            )}
          </div>
        )}
      </div>
      <div ref={helpRef} className="board-dock-pill board-help-wrap">
        <button type="button" className="icon-button" aria-label="快捷键与手势" title="快捷键与手势 (?)" aria-expanded={helpOpen} onClick={() => setHelpOpen(v => !v)}>
          <span className="board-help-glyph" aria-hidden="true">?</span>
        </button>
        {helpOpen && (
          <div className="board-shortcuts-pop" role="dialog" aria-label="快捷键与手势">
            <div className="shortcuts-title">画布操作与快捷键</div>
            <div className="shortcuts-grid">
              <span>平移画布</span><kbd>双指滑动 / Space+拖</kbd>
              <span>缩放画布</span><kbd>双指捏合 / ⌘+滚轮</kbd>
              <span>插入知识卡</span><kbd>/</kbd>
              <span>画布内搜索</span><kbd>⌘F</kbd>
              <span>选择 / 抓手</span><kbd>V / H</kbd>
              <span>文本 / 便签 / 图形</span><kbd>T / S / R</kbd>
              <span>连线 / 画笔 / 分区</span><kbd>L / P / F</kbd>
              <span>等比缩放</span><kbd>⇧+拖拽角点</kbd>
              <span>微调位置</span><kbd>↑↓←→ / ⇧+方向键</kbd>
              <span>复制 / 粘贴 / 副本</span><kbd>⌘C / ⌘V / ⌘D</kbd>
              <span>撤销 / 重做</span><kbd>⌘Z / ⇧⌘Z</kbd>
              <span>适应画布 / 100%</span><kbd>⌘0 / ⌘1</kbd>
            </div>
          </div>
        )}
      </div>
    </div>
  </>;
}
