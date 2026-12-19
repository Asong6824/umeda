import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import {
  BOARD_COLORS,
  boardColorToken,
  type AlignMode,
  type EdgeKind,
  type EdgeStyle,
  type LayerAction,
  type NodeStyle,
  type StrokeStyle,
} from '../../ui/whiteboardStyle';
import { Icon } from '../../ui/Icons';
import { t } from '../../messages';
import type { DistributeAxis, NodeKind, ShapeKind } from '../engine/types';

export interface PopoverRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ToolbarAnchor {
  x: number;
  y: number;
  /** True when the toolbar sits above the selected target, false when below it. */
  placedAbove: boolean;
  /** Screen-space bounding rect of the selected card/group inside the whiteboard stage. */
  targetRect?: PopoverRect;
  /** Whiteboard stage viewport size for boundary clamping. */
  stageSize?: { width: number; height: number };
}

export interface PopoverPlacementInput {
  stage: { width: number; height: number };
  bar: PopoverRect;
  trigger: PopoverRect;
  popSize: { width: number; height: number };
  placedAbove: boolean;
  targetRect?: PopoverRect;
  align?: 'center' | 'start' | 'end';
  margin?: number;
}

export interface PopoverPlacementResult {
  left: number;
  top: number;
  placement: 'above' | 'below' | 'right' | 'left';
}

function rectsOverlap(left: number, top: number, size: { width: number; height: number }, rect: PopoverRect): boolean {
  return left < rect.right && left + size.width > rect.left && top < rect.bottom && top + size.height > rect.top;
}

/**
 * Computes stage-local coordinates for a floating toolbar popover/menu so it opens
 * away from the selected card whenever possible, shifts beside the card when vertical
 * space away from the card is tight, and stays clamped inside the viewport.
 */
export function computePopoverPlacement(input: PopoverPlacementInput): PopoverPlacementResult {
  const { stage, bar, trigger, popSize, placedAbove, targetRect, align = 'center' } = input;
  const gap = 8;
  const pad = input.margin ?? 10;
  const maxX = Math.max(pad, stage.width - popSize.width - pad);
  const maxY = Math.max(pad, stage.height - popSize.height - pad);
  const clampX = (x: number) => Math.max(pad, Math.min(x, maxX));
  const clampY = (y: number) => Math.max(pad, Math.min(y, maxY));

  const triggerCenterX = (trigger.left + trigger.right) / 2;
  const idealLeft = align === 'start'
    ? trigger.left
    : align === 'end'
      ? trigger.right - popSize.width
      : triggerCenterX - popSize.width / 2;

  const leftVert = clampX(idealLeft);
  const topAbove = bar.top - gap - popSize.height;
  const topBelow = bar.bottom + gap;
  const aboveFits = topAbove >= pad && (!targetRect || !rectsOverlap(leftVert, topAbove, popSize, targetRect));
  const belowFits = topBelow + popSize.height <= stage.height - pad && (!targetRect || !rectsOverlap(leftVert, topBelow, popSize, targetRect));

  const trySide = (side: 'left' | 'right'): PopoverPlacementResult | null => {
    if (!targetRect) return null;
    const preferredTop = placedAbove ? clampY(bar.bottom + gap) : clampY(bar.top - gap - popSize.height);
    for (const sideGap of [22, 12]) {
      const left = side === 'right' ? targetRect.right + sideGap : targetRect.left - sideGap - popSize.width;
      const inStage = left >= pad && left + popSize.width <= stage.width - pad;
      if (inStage && !rectsOverlap(left, preferredTop, popSize, targetRect)) {
        return { left, top: preferredTop, placement: side };
      }
    }
    return null;
  };

  const trySides = (): PopoverPlacementResult | null => {
    if (!targetRect) return null;
    const targetCenterX = (targetRect.left + targetRect.right) / 2;
    const order: Array<'left' | 'right'> = triggerCenterX <= targetCenterX ? ['left', 'right'] : ['right', 'left'];
    for (const side of order) {
      const placed = trySide(side);
      if (placed) return placed;
    }
    return null;
  };

  if (placedAbove) {
    if (aboveFits) return { left: leftVert, top: topAbove, placement: 'above' };
    const side = trySides();
    if (side) return side;
    if (belowFits) return { left: leftVert, top: topBelow, placement: 'below' };
  } else {
    if (belowFits) return { left: leftVert, top: topBelow, placement: 'below' };
    const side = trySides();
    if (side) return side;
    if (aboveFits) return { left: leftVert, top: topAbove, placement: 'above' };
  }

  const preferUpFallback = bar.top >= stage.height - bar.bottom;
  return {
    left: leftVert,
    top: clampY(preferUpFallback ? topAbove : topBelow),
    placement: preferUpFallback ? 'above' : 'below',
  };
}

export interface NodeToolbarProps {
  kind: 'nodes';
  count: number;
  primaryKind: NodeKind;
  style: NodeStyle;
  locked?: boolean;
  folded?: boolean;
  shapeKind?: ShapeKind;
  canEditCard?: boolean;
  canOpenCard?: boolean;
  canPromoteToCard?: boolean;
  canAi?: boolean;
  aiBusy?: boolean;
  canTidySection?: boolean;
  anchor: ToolbarAnchor;
  onPatchStyle(patch: Partial<NodeStyle>, mergeKey?: string): void;
  onChangeShape?(shape: ShapeKind): void;
  onEditCard?(): void;
  onOpenCard?(): void;
  onToggleFold?(): void;
  onPromoteToCard?(): void;
  onAiAction?(kind: 'summarize' | 'compare' | 'challenge'): void;
  onTidySection?(): void;
  onToggleLock?(): void;
  onLayer?(action: LayerAction): void;
  onAlign?(mode: AlignMode): void;
  onDistribute?(axis: DistributeAxis): void;
  onWrapSection?(): void;
  onDuplicate(): void;
  onRemove(): void;
}

export interface EdgeToolbarProps {
  kind: 'edge';
  style: EdgeStyle;
  hasCustomPath?: boolean;
  anchor: ToolbarAnchor;
  onPatchStyle(patch: Partial<EdgeStyle>, mergeKey?: string): void;
  onReverse(): void;
  onResetPath?(): void;
  onEditLabel(): void;
  onRemove(): void;
}

export type FloatingToolbarProps = NodeToolbarProps | EdgeToolbarProps;

type PopoverKey =
  | 'fill'
  | 'border'
  | 'shape'
  | 'align'
  | 'ai'
  | 'more'
  | 'startArrow'
  | 'endArrow'
  | 'edgeColor'
  | 'edgeStyle'
  | null;

function ChevronDownSvg() {
  return (
    <svg className="fbar-caret" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3 4.5 3 3 3-3" />
    </svg>
  );
}

function StrokeStyleSvg({ style }: { style: StrokeStyle }) {
  const dash = style === 'dashed' ? '3.4 2.4' : style === 'dotted' ? '1.2 2.3' : undefined;
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" strokeWidth="1.8" strokeDasharray={dash} strokeLinecap="round" />
    </svg>
  );
}

function WeightDotSvg({ radius }: { radius: number }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={radius} fill="currentColor" />
    </svg>
  );
}

function ShapeSvg({ shape }: { shape: ShapeKind }) {
  if (shape === 'diamond') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <path d="M8 2.2 13.8 8 8 13.8 2.2 8Z" />
      </svg>
    );
  }
  if (shape === 'ellipse') {
    return (
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <ellipse cx="8" cy="8" rx="5.8" ry="4.4" />
      </svg>
    );
  }
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="2.3" y="3.5" width="11.4" height="9" rx="2.4" />
    </svg>
  );
}

function EdgeKindSvg({ kind }: { kind: EdgeKind }) {
  if (kind === 'straight') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><line x1="3" y1="13" x2="13" y2="3" /></svg>;
  }
  if (kind === 'bezier') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M2.5 11.5C5 11.5 5 4.5 8 4.5S11 11.5 13.5 11.5" /></svg>;
  }
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12h4a1.5 1.5 0 0 0 1.5-1.5v-5A1.5 1.5 0 0 1 9.5 4h4" /></svg>;
}

function ArrowEndSvg({ end, dir }: { end: 'none' | 'arrow'; dir: 'start' | 'end' }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="3" y1="8" x2="13" y2="8" />
      {end === 'arrow' && dir === 'start' && <path d="m6.5 4.5-3.5 3.5 3.5 3.5" />}
      {end === 'arrow' && dir === 'end' && <path d="m9.5 4.5 3.5 3.5-3.5 3.5" />}
    </svg>
  );
}

function ReverseSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 5.5A4.5 4.5 0 0 1 12.2 6M11.5 10.5A4.5 4.5 0 0 1 3.8 10" />
      <path d="M12.5 3.5V6H10M3.5 12.5V10H6" />
    </svg>
  );
}

function AlignSvg({ mode }: { mode: AlignMode }) {
  if (mode === 'left') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2.5" y1="2" x2="2.5" y2="14" /><rect x="5" y="4" width="8" height="3" rx="1" /><rect x="5" y="9" width="5" height="3" rx="1" /></svg>;
  if (mode === 'centerX') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="8" y1="2" x2="8" y2="14" /><rect x="3.5" y="4" width="9" height="3" rx="1" /><rect x="5" y="9" width="6" height="3" rx="1" /></svg>;
  if (mode === 'right') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="13.5" y1="2" x2="13.5" y2="14" /><rect x="3" y="4" width="8" height="3" rx="1" /><rect x="6" y="9" width="5" height="3" rx="1" /></svg>;
  if (mode === 'top') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="2.5" x2="14" y2="2.5" /><rect x="4" y="5" width="3" height="8" rx="1" /><rect x="9" y="5" width="3" height="5" rx="1" /></svg>;
  if (mode === 'centerY') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="8" x2="14" y2="8" /><rect x="4" y="3.5" width="3" height="9" rx="1" /><rect x="9" y="5" width="3" height="6" rx="1" /></svg>;
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="13.5" x2="14" y2="13.5" /><rect x="4" y="3" width="3" height="8" rx="1" /><rect x="9" y="6" width="3" height="5" rx="1" /></svg>;
}

function SwatchCheckSvg() {
  return (
    <svg className="fbar-swatch-check" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m2.5 6.2 2.3 2.3L9.5 3.6" />
    </svg>
  );
}

function LockSvg({ locked }: { locked: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.6" />
      {locked ? <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /> : <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />}
    </svg>
  );
}

export function FloatingToolbar(props: FloatingToolbarProps) {
  const [openMenu, setOpenMenu] = useState<PopoverKey>(null);
  const [popStyle, setPopStyle] = useState<CSSProperties | undefined>(undefined);
  const barRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!barRef.current?.contains(event.target as globalThis.Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  useEffect(() => { setOpenMenu(null); }, [props.kind]);

  useLayoutEffect(() => {
    if (!openMenu) {
      setPopStyle(undefined);
      return;
    }
    const popEl = popRef.current;
    const barEl = barRef.current;
    const itemEl = popEl?.parentElement;
    const stageEl = barEl?.closest('.hybrid-stage') as HTMLElement | null;
    if (!popEl || !barEl || !itemEl || !stageEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    const barRect = barEl.getBoundingClientRect();
    const itemRect = itemEl.getBoundingClientRect();
    const popRect = popEl.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0 || popRect.width <= 0 || popRect.height <= 0) return;

    const align: 'center' | 'start' | 'end' =
      openMenu === 'more' ? 'end'
        : openMenu === 'ai' || openMenu === 'startArrow' || openMenu === 'endArrow' ? 'start'
          : 'center';

    const placed = computePopoverPlacement({
      stage: props.anchor.stageSize ?? { width: stageRect.width, height: stageRect.height },
      bar: {
        left: barRect.left - stageRect.left,
        top: barRect.top - stageRect.top,
        right: barRect.right - stageRect.left,
        bottom: barRect.bottom - stageRect.top,
      },
      trigger: {
        left: itemRect.left - stageRect.left,
        top: itemRect.top - stageRect.top,
        right: itemRect.right - stageRect.left,
        bottom: itemRect.bottom - stageRect.top,
      },
      popSize: { width: popRect.width, height: popRect.height },
      placedAbove: props.anchor.placedAbove,
      targetRect: props.anchor.targetRect,
      align,
    });

    const itemLeft = itemRect.left - stageRect.left;
    const itemTop = itemRect.top - stageRect.top;
    setPopStyle({
      left: `${Math.round(placed.left - itemLeft)}px`,
      top: `${Math.round(placed.top - itemTop)}px`,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    });
  }, [
    openMenu,
    props.anchor.x,
    props.anchor.y,
    props.anchor.placedAbove,
    props.anchor.targetRect?.left,
    props.anchor.targetRect?.top,
    props.anchor.targetRect?.right,
    props.anchor.targetRect?.bottom,
    props.anchor.stageSize?.width,
    props.anchor.stageSize?.height,
  ]);

  const toggle = (key: PopoverKey) => {
    setPopStyle(undefined);
    setOpenMenu(prev => (prev === key ? null : key));
  };
  const colorToken = boardColorToken(props.style.color);
  const popDirClass = props.anchor.placedAbove ? ' is-up' : '';

  return (
    <div
      ref={barRef}
      className="board-float-bar"
      role="toolbar"
      aria-label={props.kind === 'edge' ? '连线快捷样式' : '节点快捷操作'}
      style={{ left: `${props.anchor.x}px`, top: `${props.anchor.y}px` }}
      onPointerDown={event => event.stopPropagation()}
      onMouseDown={event => event.stopPropagation()}
    >
      {props.kind === 'nodes' ? <>
        {/* Semantic actions first for rich KOS cards, text promotion, or section tidy */}
        {props.count === 1 && props.primaryKind === 'card' && (props.canEditCard || props.canOpenCard) && <>
          {props.canEditCard && props.onEditCard && (
            <button type="button" className="fbar-icon" title={`${t('edit')} (Enter)`} aria-label={t('edit')} onClick={props.onEditCard}>
              <Icon name="edit" width={14} height={14} />
            </button>
          )}
          {props.canOpenCard && props.onOpenCard && (
            <button type="button" className="fbar-icon" title={t('open')} aria-label={t('open')} onClick={props.onOpenCard}>
              <Icon name="open" width={14} height={14} />
            </button>
          )}
          {props.onToggleFold && (
            <button type="button" className="fbar-icon" title={t(props.folded ? 'expandCard' : 'foldCard')} aria-label={t(props.folded ? 'expandCard' : 'foldCard')} onClick={props.onToggleFold}>
              <Icon name={props.folded ? 'plus' : 'minus'} width={14} height={14} />
            </button>
          )}
          <span className="fbar-sep" />
        </>}

        {props.count === 1 && props.canPromoteToCard && props.onPromoteToCard && <>
          <button type="button" className="fbar-pill-btn" title="将此画布想法沉淀为正式知识卡片" onClick={props.onPromoteToCard}>
            <Icon name="cards" width={13} height={13} />
            <span>转为卡片</span>
          </button>
          <span className="fbar-sep" />
        </>}

        {props.count === 1 && props.primaryKind === 'shape' && props.onChangeShape && (
          <div className="fbar-item">
            <button type="button" className="fbar-trigger" title="切换图形" aria-label="切换图形" aria-expanded={openMenu === 'shape'} onClick={() => toggle('shape')}>
              <ShapeSvg shape={props.shapeKind ?? 'rect'} />
              <ChevronDownSvg />
            </button>
            {openMenu === 'shape' && (
              <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
                <span className="fbar-pop-title">图形样式</span>
                <div className="fbar-grid-3" role="group" aria-label="图形">
                  {([
                    { value: 'rect' as const, label: '圆角矩形' },
                    { value: 'diamond' as const, label: '菱形' },
                    { value: 'ellipse' as const, label: '椭圆' },
                  ]).map(opt => (
                    <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={(props.shapeKind ?? 'rect') === opt.value} onClick={() => { props.onChangeShape?.(opt.value); setOpenMenu(null); }}>
                      <ShapeSvg shape={opt.value} />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {props.count === 1 && props.primaryKind === 'section' && props.canTidySection && props.onTidySection && <>
          <button type="button" className="fbar-pill-btn" title="自动网格整理分区内卡片" onClick={props.onTidySection}>
            <Icon name="grid" width={13} height={13} />
            <span>整理分区</span>
          </button>
          <span className="fbar-sep" />
        </>}

        {/* Appearance: Fill color + opacity */}
        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="颜色与不透明度" aria-label="颜色" aria-expanded={openMenu === 'fill'} onClick={() => toggle('fill')}>
            <span className={`fbar-fill-dot${colorToken ? '' : ' is-default'}`} style={colorToken ? { '--swatch-color': colorToken } as CSSProperties : undefined} />
            <ChevronDownSvg />
          </button>
          {openMenu === 'fill' && (
            <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
              <div className="fbar-swatches" role="group" aria-label="颜色">
                {BOARD_COLORS.map(swatch => {
                  const active = props.style.color === swatch.id;
                  return (
                    <button
                      key={swatch.id ?? 'default'}
                      type="button"
                      className={`fbar-swatch${swatch.id === undefined ? ' is-default' : ''}`}
                      title={swatch.label}
                      aria-label={swatch.label}
                      aria-pressed={active}
                      style={{ '--swatch-color': swatch.token } as CSSProperties}
                      onClick={() => props.onPatchStyle({ color: swatch.id })}
                    >
                      {active && swatch.id !== undefined && <SwatchCheckSvg />}
                    </button>
                  );
                })}
              </div>
              <div className="fbar-opacity">
                <div className="fbar-pop-head"><span>不透明度</span><span>{props.style.opacity}%</span></div>
                <input
                  className="inspector-slider"
                  type="range"
                  min={20}
                  max={100}
                  step={5}
                  value={props.style.opacity}
                  aria-label="不透明度"
                  onChange={event => props.onPatchStyle({ opacity: Number(event.target.value) }, 'opacity-nodes')}
                />
              </div>
            </div>
          )}
        </div>

        {/* Border style + weight */}
        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="边框样式与粗细" aria-label="边框样式" aria-expanded={openMenu === 'border'} onClick={() => toggle('border')}>
            <span className="fbar-ring-dot" style={colorToken ? { borderColor: colorToken } : undefined} />
            <ChevronDownSvg />
          </button>
          {openMenu === 'border' && (
            <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
              <span className="fbar-pop-title">边框样式</span>
              <div className="fbar-grid-3" role="group" aria-label="边框线型">
                {([
                  { value: 'solid' as const, label: '实线' },
                  { value: 'dashed' as const, label: '虚线' },
                  { value: 'dotted' as const, label: '点线' },
                ]).map(opt => (
                  <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={props.style.strokeStyle === opt.value} onClick={() => props.onPatchStyle({ strokeStyle: opt.value })}>
                    <StrokeStyleSvg style={opt.value} />
                  </button>
                ))}
              </div>
              <div className="fbar-grid-3" role="group" aria-label="边框粗细">
                {([
                  { value: 1 as const, label: '细', r: 2 },
                  { value: 2 as const, label: '中', r: 3.1 },
                  { value: 3 as const, label: '粗', r: 4.2 },
                ]).map(opt => (
                  <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={props.style.strokeWidth === opt.value} onClick={() => props.onPatchStyle({ strokeWidth: opt.value })}>
                    <WeightDotSvg radius={opt.r} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Multi-select alignment + distribution */}
        {props.count >= 2 && props.onAlign && (
          <div className="fbar-item">
            <button type="button" className="fbar-trigger" title="对齐与等距分布" aria-label="对齐" aria-expanded={openMenu === 'align'} onClick={() => toggle('align')}>
              <AlignSvg mode="left" />
              <ChevronDownSvg />
            </button>
            {openMenu === 'align' && (
              <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
                <span className="fbar-pop-title">对齐 ({props.count})</span>
                <div className="fbar-grid-3" role="group" aria-label="对齐方式">
                  {([
                    { mode: 'left' as const, label: '左对齐' },
                    { mode: 'centerX' as const, label: '水平居中' },
                    { mode: 'right' as const, label: '右对齐' },
                    { mode: 'top' as const, label: '顶对齐' },
                    { mode: 'centerY' as const, label: '垂直居中' },
                    { mode: 'bottom' as const, label: '底对齐' },
                  ]).map(opt => (
                    <button key={opt.mode} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} onClick={() => { props.onAlign?.(opt.mode); setOpenMenu(null); }}>
                      <AlignSvg mode={opt.mode} />
                    </button>
                  ))}
                </div>
                {props.count >= 3 && props.onDistribute && (
                  <div className="fbar-grid-2" role="group" aria-label="等距分布">
                    <button type="button" className="fbar-cell fbar-dist-btn" onClick={() => { props.onDistribute?.('horizontal'); setOpenMenu(null); }}>水平等距</button>
                    <button type="button" className="fbar-cell fbar-dist-btn" onClick={() => { props.onDistribute?.('vertical'); setOpenMenu(null); }}>垂直等距</button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Contextual AI actions right on the floating bar when knowledge cards are selected */}
        {props.canAi && props.onAiAction && (
          <div className="fbar-item">
            <button type="button" className="fbar-icon fbar-ai-btn" title={t('aiMenu')} aria-label={t('aiMenu')} disabled={props.aiBusy} aria-expanded={openMenu === 'ai'} onClick={() => toggle('ai')}>
              <Icon name="spark" width={14} height={14} />
            </button>
            {openMenu === 'ai' && (
              <div ref={popRef} className={`fbar-menu is-narrow${popDirClass}`} style={popStyle} role="menu">
                {(['summarize', 'compare', 'challenge'] as const).map(kind => (
                  <button key={kind} type="button" role="menuitem" disabled={props.aiBusy} onClick={() => { setOpenMenu(null); props.onAiAction?.(kind); }}>
                    <span>{t(kind === 'compare' ? 'aiCompare' : kind === 'challenge' ? 'aiChallenge' : 'aiSummarize')}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <span className="fbar-sep" />

        <button type="button" className="fbar-icon" title="复制副本 ⌘D" aria-label="复制" onClick={props.onDuplicate}>
          <Icon name="cards" width={14} height={14} />
        </button>

        {props.count >= 2 && props.onWrapSection && (
          <button type="button" className="fbar-icon" title="打包进分区" aria-label="打包进分区" onClick={props.onWrapSection}>
            <Icon name="frame" width={14} height={14} />
          </button>
        )}

        {props.onToggleLock && (
          <button type="button" className={`fbar-icon${props.locked ? ' is-active' : ''}`} title={props.locked ? '解锁位置' : '锁定位置'} aria-label={props.locked ? '解锁' : '锁定'} aria-pressed={!!props.locked} onClick={props.onToggleLock}>
            <LockSvg locked={!!props.locked} />
          </button>
        )}

        <div className="fbar-item">
          <button type="button" className="fbar-icon" title="更多操作" aria-label="更多操作" aria-expanded={openMenu === 'more'} onClick={() => toggle('more')}>
            <Icon name="more" width={15} height={15} />
          </button>
          {openMenu === 'more' && (
            <div ref={popRef} className={`fbar-menu${popDirClass}`} style={popStyle} role="menu">
              <button type="button" role="menuitem" onClick={() => { props.onDuplicate(); setOpenMenu(null); }}>
                <span>创建副本</span><kbd>⌘D</kbd>
              </button>
              {props.count === 1 && props.onLayer && <>
                <span className="fbar-menu-sep" />
                <button type="button" role="menuitem" onClick={() => { props.onLayer?.('front'); setOpenMenu(null); }}>置于顶层</button>
                <button type="button" role="menuitem" onClick={() => { props.onLayer?.('forward'); setOpenMenu(null); }}>上移一层</button>
                <button type="button" role="menuitem" onClick={() => { props.onLayer?.('backward'); setOpenMenu(null); }}>下移一层</button>
                <button type="button" role="menuitem" onClick={() => { props.onLayer?.('back'); setOpenMenu(null); }}>置于底层</button>
              </>}
              <span className="fbar-menu-sep" />
              <button type="button" role="menuitem" className="danger" onClick={() => { props.onRemove(); setOpenMenu(null); }}>
                <span>{t('removeFromBoard')}</span><kbd>⌫</kbd>
              </button>
            </div>
          )}
        </div>
      </> : <>
        {/* Edge toolbar */}
        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="起点箭头" aria-label="起点箭头" aria-expanded={openMenu === 'startArrow'} onClick={() => toggle('startArrow')}>
            <ArrowEndSvg end={props.style.fromEnd} dir="start" />
            <ChevronDownSvg />
          </button>
          {openMenu === 'startArrow' && (
            <div ref={popRef} className={`fbar-menu is-narrow${popDirClass}`} style={popStyle} role="menu">
              <button type="button" role="menuitem" aria-checked={props.style.fromEnd === 'none'} onClick={() => { props.onPatchStyle({ fromEnd: 'none' }); setOpenMenu(null); }}>
                <ArrowEndSvg end="none" dir="start" /><span>无箭头</span>
              </button>
              <button type="button" role="menuitem" aria-checked={props.style.fromEnd === 'arrow'} onClick={() => { props.onPatchStyle({ fromEnd: 'arrow' }); setOpenMenu(null); }}>
                <ArrowEndSvg end="arrow" dir="start" /><span>箭头</span>
              </button>
            </div>
          )}
        </div>

        <button type="button" className="fbar-icon" title="反转连线方向" aria-label="反转连线方向" onClick={props.onReverse}>
          <ReverseSvg />
        </button>

        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="终点箭头" aria-label="终点箭头" aria-expanded={openMenu === 'endArrow'} onClick={() => toggle('endArrow')}>
            <ArrowEndSvg end={props.style.toEnd} dir="end" />
            <ChevronDownSvg />
          </button>
          {openMenu === 'endArrow' && (
            <div ref={popRef} className={`fbar-menu is-narrow${popDirClass}`} style={popStyle} role="menu">
              <button type="button" role="menuitem" aria-checked={props.style.toEnd === 'none'} onClick={() => { props.onPatchStyle({ toEnd: 'none' }); setOpenMenu(null); }}>
                <ArrowEndSvg end="none" dir="end" /><span>无箭头</span>
              </button>
              <button type="button" role="menuitem" aria-checked={props.style.toEnd === 'arrow'} onClick={() => { props.onPatchStyle({ toEnd: 'arrow' }); setOpenMenu(null); }}>
                <ArrowEndSvg end="arrow" dir="end" /><span>箭头</span>
              </button>
            </div>
          )}
        </div>

        <span className="fbar-sep" />

        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="线条颜色与不透明度" aria-label="线条颜色" aria-expanded={openMenu === 'edgeColor'} onClick={() => toggle('edgeColor')}>
            <span className="fbar-ring-dot" style={colorToken ? { borderColor: colorToken } : undefined} />
            <ChevronDownSvg />
          </button>
          {openMenu === 'edgeColor' && (
            <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
              <div className="fbar-swatches" role="group" aria-label="线条颜色">
                {BOARD_COLORS.map(swatch => {
                  const active = props.style.color === swatch.id;
                  return (
                    <button
                      key={swatch.id ?? 'default'}
                      type="button"
                      className={`fbar-swatch${swatch.id === undefined ? ' is-default' : ''}`}
                      title={swatch.label}
                      aria-label={swatch.label}
                      aria-pressed={active}
                      style={{ '--swatch-color': swatch.token } as CSSProperties}
                      onClick={() => props.onPatchStyle({ color: swatch.id })}
                    >
                      {active && swatch.id !== undefined && <SwatchCheckSvg />}
                    </button>
                  );
                })}
              </div>
              <div className="fbar-opacity">
                <div className="fbar-pop-head"><span>不透明度</span><span>{props.style.opacity}%</span></div>
                <input
                  className="inspector-slider"
                  type="range"
                  min={20}
                  max={100}
                  step={5}
                  value={props.style.opacity}
                  aria-label="不透明度"
                  onChange={event => props.onPatchStyle({ opacity: Number(event.target.value) }, 'opacity-edge')}
                />
              </div>
            </div>
          )}
        </div>

        <div className="fbar-item">
          <button type="button" className="fbar-trigger" title="连线样式（避障折线 / 直线 / 曲线）" aria-label="连线样式" aria-expanded={openMenu === 'edgeStyle'} onClick={() => toggle('edgeStyle')}>
            <EdgeKindSvg kind={props.style.edgeType} />
            <ChevronDownSvg />
          </button>
          {openMenu === 'edgeStyle' && (
            <div ref={popRef} className={`fbar-popover${popDirClass}`} style={popStyle}>
              <span className="fbar-pop-title">连线样式</span>
              <div className="fbar-grid-3" role="group" aria-label="连线类型">
                {([
                  { value: 'step' as const, label: '正交避障折线' },
                  { value: 'straight' as const, label: '直线' },
                  { value: 'bezier' as const, label: '曲线' },
                ]).map(opt => (
                  <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={props.style.edgeType === opt.value} onClick={() => props.onPatchStyle({ edgeType: opt.value })}>
                    <EdgeKindSvg kind={opt.value} />
                  </button>
                ))}
              </div>
              <div className="fbar-grid-3" role="group" aria-label="线条虚实">
                {([
                  { value: 'solid' as const, label: '实线' },
                  { value: 'dashed' as const, label: '虚线' },
                  { value: 'dotted' as const, label: '点线' },
                ]).map(opt => (
                  <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={props.style.strokeStyle === opt.value} onClick={() => props.onPatchStyle({ strokeStyle: opt.value })}>
                    <StrokeStyleSvg style={opt.value} />
                  </button>
                ))}
              </div>
              <div className="fbar-grid-3" role="group" aria-label="线条粗细">
                {([
                  { value: 1.5 as const, label: '细', r: 2 },
                  { value: 2.5 as const, label: '中', r: 3.1 },
                  { value: 3.5 as const, label: '粗', r: 4.2 },
                ]).map(opt => (
                  <button key={opt.value} type="button" className="fbar-cell" title={opt.label} aria-label={opt.label} aria-pressed={props.style.strokeWidth === opt.value} onClick={() => props.onPatchStyle({ strokeWidth: opt.value })}>
                    <WeightDotSvg radius={opt.r} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <button type="button" className="fbar-text-btn" title="添加 / 编辑连线说明 (Enter)" aria-label="添加连线文字" onClick={props.onEditLabel}>
          +T
        </button>

        {props.hasCustomPath && props.onResetPath && (
          <button type="button" className="fbar-icon" title="重置连线形态为自动路由" aria-label="重置连线路径" onClick={props.onResetPath}>
            <Icon name="refresh" width={14} height={14} />
          </button>
        )}

        <span className="fbar-sep" />

        <button type="button" className="fbar-icon danger" title="删除连线" aria-label="删除连线" onClick={props.onRemove}>
          <Icon name="trash" width={14} height={14} />
        </button>
      </>}
    </div>
  );
}
