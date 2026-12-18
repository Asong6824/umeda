import { BOARD_COLORS, type AlignMode, type EdgeKind, type EdgeStyle, type LayerAction, type NodeStyle, type StrokeStyle } from './whiteboardStyle';
import { Icon } from './Icons';

interface NodeInspectorProps {
  kind: 'nodes';
  count: number;
  style: NodeStyle;
  onPatchStyle(patch: Partial<NodeStyle>): void;
  onLayer?(action: LayerAction): void;
  onAlign?(mode: AlignMode): void;
  onWrapSection?(): void;
  onDuplicate(): void;
  onRemove(): void;
}

interface EdgeInspectorProps {
  kind: 'edge';
  style: EdgeStyle;
  label: string;
  onLabelChange(value: string): void;
  onPatchStyle(patch: Partial<EdgeStyle>): void;
  onRemove(): void;
}

export type WhiteboardInspectorProps = NodeInspectorProps | EdgeInspectorProps;

function StrokeWidthSvg({ thickness }: { thickness: number }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><line x1="2.5" y1="8" x2="13.5" y2="8" stroke="currentColor" strokeWidth={thickness} strokeLinecap="round" /></svg>;
}

function StrokeStyleSvg({ style }: { style: StrokeStyle }) {
  const dash = style === 'dashed' ? '3.2 2.4' : style === 'dotted' ? '1.2 2.3' : undefined;
  return <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" strokeWidth="1.8" strokeDasharray={dash} strokeLinecap="round" /></svg>;
}

function EdgeKindSvg({ kind }: { kind: EdgeKind }) {
  if (kind === 'straight') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 13 13 3M9 3h4v4" /></svg>;
  }
  if (kind === 'bezier') {
    return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 13C3 7.5 6.5 4 13 4M10 2l3 2-3 2" /></svg>;
  }
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12h4a1.5 1.5 0 0 0 1.5-1.5v-5A1.5 1.5 0 0 1 9.5 4h4M11 2l2.5 2L11 6" /></svg>;
}

function ArrowHeadSvg({ mode }: { mode: 'none' | 'end' | 'both' }) {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="3" y1="8" x2="13" y2="8" />
    {(mode === 'end' || mode === 'both') && <path d="m10 5 3 3-3 3" />}
    {mode === 'both' && <path d="m6 5-3 3 3 3" />}
  </svg>;
}

function LayerSvg({ action }: { action: LayerAction }) {
  if (action === 'back') return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 2.5v8M5 7.5l3 3 3-3M3 13.5h10" /></svg>;
  if (action === 'backward') return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3v10M5 10l3 3 3-3" /></svg>;
  if (action === 'forward') return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13V3M5 6l3-3 3 3" /></svg>;
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 13.5v-8M5 8.5l3-3 3 3M3 2.5h10" /></svg>;
}

function AlignSvg({ mode }: { mode: AlignMode }) {
  if (mode === 'left') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2.5" y1="2" x2="2.5" y2="14" /><rect x="5" y="4" width="8" height="3" rx="1" /><rect x="5" y="9" width="5" height="3" rx="1" /></svg>;
  if (mode === 'centerX') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="8" y1="2" x2="8" y2="14" /><rect x="3.5" y="4" width="9" height="3" rx="1" /><rect x="5" y="9" width="6" height="3" rx="1" /></svg>;
  if (mode === 'right') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="13.5" y1="2" x2="13.5" y2="14" /><rect x="3" y="4" width="8" height="3" rx="1" /><rect x="6" y="9" width="5" height="3" rx="1" /></svg>;
  if (mode === 'top') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="2.5" x2="14" y2="2.5" /><rect x="4" y="5" width="3" height="8" rx="1" /><rect x="9" y="5" width="3" height="5" rx="1" /></svg>;
  if (mode === 'centerY') return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="8" x2="14" y2="8" /><rect x="4" y="3.5" width="3" height="9" rx="1" /><rect x="9" y="5" width="3" height="6" rx="1" /></svg>;
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><line x1="2" y1="13.5" x2="14" y2="13.5" /><rect x="4" y="3" width="3" height="8" rx="1" /><rect x="9" y="6" width="3" height="5" rx="1" /></svg>;
}

export function WhiteboardInspector(props: WhiteboardInspectorProps) {
  const activeColor = props.style.color;
  const strokeStyle = props.style.strokeStyle;
  const opacity = props.style.opacity;

  return (
    <aside className="board-inspector" aria-label={props.kind === 'edge' ? '连线样式' : '元素样式'} onMouseDown={event => event.stopPropagation()}>
      <div className="inspector-section">
        <span className="inspector-label">{props.kind === 'edge' ? '线条颜色' : '颜色'}</span>
        <div className="inspector-swatches" role="group" aria-label="颜色">
          {BOARD_COLORS.map(swatch => {
            const active = activeColor === swatch.id;
            return (
              <button
                key={swatch.id ?? 'default'}
                type="button"
                className={`inspector-swatch${swatch.id === undefined ? ' is-default' : ''}`}
                aria-label={swatch.label}
                title={swatch.label}
                aria-pressed={active}
                style={{ '--swatch-color': swatch.token } as React.CSSProperties}
                onClick={() => props.onPatchStyle({ color: swatch.id })}
              />
            );
          })}
        </div>
      </div>

      <div className="inspector-section">
        <span className="inspector-label">{props.kind === 'edge' ? '线条粗细' : '边框粗细'}</span>
        <div className="inspector-row" role="group" aria-label="粗细">
          {props.kind === 'edge' ? ([
            { value: 1.5 as const, label: '细', visual: 1.4 },
            { value: 2.5 as const, label: '中', visual: 2.4 },
            { value: 3.5 as const, label: '粗', visual: 3.6 },
          ]).map(opt => (
            <button key={opt.value} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
              aria-pressed={props.style.strokeWidth === opt.value}
              onClick={() => props.onPatchStyle({ strokeWidth: opt.value })}>
              <StrokeWidthSvg thickness={opt.visual} />
            </button>
          )) : ([
            { value: 1 as const, label: '细', visual: 1.3 },
            { value: 2 as const, label: '中', visual: 2.3 },
            { value: 3 as const, label: '粗', visual: 3.4 },
          ]).map(opt => (
            <button key={opt.value} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
              aria-pressed={props.style.strokeWidth === opt.value}
              onClick={() => props.onPatchStyle({ strokeWidth: opt.value })}>
              <StrokeWidthSvg thickness={opt.visual} />
            </button>
          ))}
        </div>
      </div>

      <div className="inspector-section">
        <span className="inspector-label">{props.kind === 'edge' ? '线条样式' : '边框样式'}</span>
        <div className="inspector-row" role="group" aria-label="线条样式">
          {([
            { value: 'solid' as const, label: '实线' },
            { value: 'dashed' as const, label: '虚线' },
            { value: 'dotted' as const, label: '点线' },
          ]).map(opt => (
            <button key={opt.value} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
              aria-pressed={strokeStyle === opt.value}
              onClick={() => props.onPatchStyle({ strokeStyle: opt.value })}>
              <StrokeStyleSvg style={opt.value} />
            </button>
          ))}
        </div>
      </div>

      {props.kind === 'edge' && <>
        <div className="inspector-section">
          <span className="inspector-label">连线类型</span>
          <div className="inspector-row" role="group" aria-label="连线类型">
            {([
              { value: 'straight' as const, label: '直线' },
              { value: 'bezier' as const, label: '曲线' },
              { value: 'step' as const, label: '折线' },
            ]).map(opt => (
              <button key={opt.value} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
                aria-pressed={props.style.edgeType === opt.value}
                onClick={() => props.onPatchStyle({ edgeType: opt.value })}>
                <EdgeKindSvg kind={opt.value} />
              </button>
            ))}
          </div>
        </div>

        <div className="inspector-section">
          <span className="inspector-label">箭头</span>
          <div className="inspector-row" role="group" aria-label="箭头">
            {([
              { id: 'none' as const, label: '无箭头', fromEnd: 'none' as const, toEnd: 'none' as const },
              { id: 'end' as const, label: '单向箭头', fromEnd: 'none' as const, toEnd: 'arrow' as const },
              { id: 'both' as const, label: '双向箭头', fromEnd: 'arrow' as const, toEnd: 'arrow' as const },
            ]).map(opt => {
              const active = props.style.fromEnd === opt.fromEnd && props.style.toEnd === opt.toEnd;
              return (
                <button key={opt.id} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
                  aria-pressed={active}
                  onClick={() => props.onPatchStyle({ fromEnd: opt.fromEnd, toEnd: opt.toEnd })}>
                  <ArrowHeadSvg mode={opt.id} />
                </button>
              );
            })}
          </div>
        </div>

        <div className="inspector-section">
          <span className="inspector-label">关系说明</span>
          <input className="inspector-input" placeholder="双击连线也可直接输入" value={props.label}
            onChange={event => props.onLabelChange(event.target.value)} />
        </div>
      </>}

      <div className="inspector-section">
        <div className="inspector-label-row">
          <span className="inspector-label">不透明度</span>
          <span className="inspector-value">{opacity}</span>
        </div>
        <input className="inspector-slider" type="range" min={20} max={100} step={5} value={opacity}
          aria-label="不透明度"
          onChange={event => props.onPatchStyle({ opacity: Number(event.target.value) })} />
      </div>

      {props.kind === 'nodes' && props.count === 1 && props.onLayer && (
        <div className="inspector-section">
          <span className="inspector-label">层级</span>
          <div className="inspector-row" role="group" aria-label="层级">
            {([
              { action: 'back' as const, label: '置于底层' },
              { action: 'backward' as const, label: '下移一层' },
              { action: 'forward' as const, label: '上移一层' },
              { action: 'front' as const, label: '置于顶层' },
            ]).map(opt => (
              <button key={opt.action} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
                onClick={() => props.onLayer?.(opt.action)}>
                <LayerSvg action={opt.action} />
              </button>
            ))}
          </div>
        </div>
      )}

      {props.kind === 'nodes' && props.count >= 2 && props.onAlign && (
        <div className="inspector-section">
          <span className="inspector-label">对齐 ({props.count})</span>
          <div className="inspector-row inspector-row-tight" role="group" aria-label="对齐">
            {([
              { mode: 'left' as const, label: '左对齐' },
              { mode: 'centerX' as const, label: '水平居中' },
              { mode: 'right' as const, label: '右对齐' },
              { mode: 'top' as const, label: '顶对齐' },
              { mode: 'centerY' as const, label: '垂直居中' },
              { mode: 'bottom' as const, label: '底对齐' },
            ]).map(opt => (
              <button key={opt.mode} type="button" className="inspector-btn" title={opt.label} aria-label={opt.label}
                onClick={() => props.onAlign?.(opt.mode)}>
                <AlignSvg mode={opt.mode} />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="inspector-section">
        <span className="inspector-label">操作</span>
        <div className="inspector-row" role="group" aria-label="操作">
          {props.kind === 'nodes' && (
            <button type="button" className="inspector-btn" title="复制 ⌘D" aria-label="复制" onClick={props.onDuplicate}>
              <Icon name="cards" width={14} height={14} />
            </button>
          )}
          {props.kind === 'nodes' && props.count >= 2 && props.onWrapSection && (
            <button type="button" className="inspector-btn" title="打包进分区" aria-label="打包进分区" onClick={props.onWrapSection}>
              <Icon name="frame" width={14} height={14} />
            </button>
          )}
          <button type="button" className="inspector-btn danger" title="从白板移除" aria-label="从白板移除" onClick={props.onRemove}>
            <Icon name="trash" width={14} height={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}
