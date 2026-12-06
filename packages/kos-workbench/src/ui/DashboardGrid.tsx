import { useEffect, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { BENTO_GAP, BENTO_ROW_HEIGHT, bentoLayoutRows, moveBentoItem, resizeBentoItemFromEdges, type BentoLayoutItem, type BentoResizeDirection, type DashboardCardId } from '../core/bento-layout';
import { Icon } from './Icons';
import type { dashboardCopy } from '../dashboard/copy';
const directions: BentoResizeDirection[] = ['n','s','e','w','ne','nw','se','sw'];
const minimum = { schedule: 6, goals: 4, progress: 6, heatmap: 4, today: 4, action: 4, input: 4, knowledge: 4, review: 4, system: 4 };
const STEP = BENTO_ROW_HEIGHT + BENTO_GAP;
export function DashboardGrid({ layout, editing, change, render, copy }: { layout: BentoLayoutItem[]; editing: boolean; change(value: BentoLayoutItem[]): void; render(id: DashboardCardId): ReactNode; copy: ReturnType<typeof dashboardCopy> }) {
  const grid = useRef<HTMLDivElement>(null), [preview, setPreview] = useState<BentoLayoutItem[] | null>(null);
  const gesture = useRef<{ id: DashboardCardId; direction?: BentoResizeDirection; x: number; y: number; original: BentoLayoutItem[]; step: number; next: BentoLayoutItem[] } | null>(null);
  const shown = preview ?? layout;
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { gesture.current = null; setPreview(null); } };
    window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape);
  }, []);
  const begin = (event: PointerEvent, id: DashboardCardId, direction?: BentoResizeDirection) => {
    if (event.button !== 0 || !grid.current || matchMedia('(max-width: 650px)').matches) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id, direction, x: event.clientX, y: event.clientY, original: layout, step: (grid.current.clientWidth + BENTO_GAP) / 12, next: layout };
  };
  const move = (event: PointerEvent) => {
    const g = gesture.current; if (!g) return;
    const dx = Math.round((event.clientX - g.x) / g.step), dy = Math.round((event.clientY - g.y) / STEP), item = g.original.find(value => value.id === g.id)!;
    g.next = g.direction ? resizeBentoItemFromEdges(g.original, g.id, g.direction, dx, dy, minimum) : moveBentoItem(g.original, g.id, item.x + dx, item.y + dy, minimum);
    setPreview(g.next);
  };
  const cancel = () => { gesture.current = null; setPreview(null); };
  const end = () => { if (gesture.current) change(gesture.current.next); cancel(); };
  const reorder = (id: DashboardCardId, delta: number) => {
    const order = [...layout].sort((a,b) => a.y-b.y || a.x-b.x), index = order.findIndex(item => item.id === id), target = index + delta;
    if (target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    let y = 0; change(order.map(item => { const next = { ...item, x: 0, y }; y += item.h; return next; }));
  };
  return <div ref={grid} className={`dashboard-grid${editing ? ' editing' : ''}`} style={{ height: bentoLayoutRows(shown, minimum) * STEP - BENTO_GAP }}>
    {[...shown].sort((a,b) => a.y-b.y || a.x-b.x).map(item => <section key={item.id} className={`dashboard-card dashboard-${item.id}`} style={{ left: `calc(${item.x / 12 * 100}% + ${item.x / 12 * BENTO_GAP}px)`, top: item.y * STEP, width: `calc(${item.w / 12 * 100}% - ${BENTO_GAP * (1-item.w/12)}px)`, height: Math.max(item.h, minimum[item.id]) * STEP - BENTO_GAP }} aria-label={copy[item.id]}>
      <header><h2>{copy[item.id]}</h2>{editing && <><span className="dashboard-size" aria-hidden="true">{item.w} × {item.h}</span>
        <button className="dashboard-grip" aria-label={`${copy.move} · ${copy[item.id]}`} title={copy.keyboard} onPointerDown={event => begin(event, item.id)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onKeyDown={event => {
          if (event.key === 'Escape') { cancel(); return; }
          const delta = { ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1] }[event.key]; if (!delta) return;
          event.preventDefault(); change(event.shiftKey ? resizeBentoItemFromEdges(layout, item.id, delta[0] ? 'e' : 's', delta[0], delta[1], minimum) : moveBentoItem(layout, item.id, item.x+delta[0], item.y+delta[1], minimum));
        }}><Icon name="grip" /></button>
        <span className="dashboard-reorder"><button aria-label={`${copy.up} · ${copy[item.id]}`} onClick={() => reorder(item.id,-1)}><Icon name="back" /></button><button aria-label={`${copy.down} · ${copy[item.id]}`} onClick={() => reorder(item.id,1)}><Icon name="back" /></button></span>
      </>}</header>
      <div className="dashboard-card-body">{render(item.id)}</div>
      {editing && directions.map(direction => <span key={direction} className={`dashboard-resize ${direction}`} aria-hidden="true" onPointerDown={event => begin(event, item.id, direction)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} />)}
    </section>)}
  </div>;
}
