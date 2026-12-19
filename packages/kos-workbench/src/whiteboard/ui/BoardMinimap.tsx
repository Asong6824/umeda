import { useEffect, useRef } from 'react';
import type { WhiteboardEngine } from '../engine/engine';
import { resolvePaletteFromElement } from '../engine/renderer';
import { nodeRect, type Point, type Rect } from '../engine/types';
import { getVisibleWorldRect } from '../engine/viewport';

const MAP_W = 192;
const MAP_H = 128;
const MAP_PAD = 10;

interface MinimapTransform {
  minX: number;
  minY: number;
  scale: number;
  offsetX: number;
  offsetY: number;
}

function computeMinimapTransform(engine: WhiteboardEngine): { bounds: Rect; transform: MinimapTransform } {
  const vp = engine.getViewport();
  const viewSize = engine.getViewSize();
  const visible = getVisibleWorldRect(vp, viewSize.width, viewSize.height, 0);

  let minX = visible.x;
  let minY = visible.y;
  let maxX = visible.x + visible.width;
  let maxY = visible.y + visible.height;

  for (const node of engine.getNodes()) {
    const r = nodeRect(node);
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.width > maxX) maxX = r.x + r.width;
    if (r.y + r.height > maxY) maxY = r.y + r.height;
  }

  const padWorld = 80;
  minX -= padWorld;
  minY -= padWorld;
  maxX += padWorld;
  maxY += padWorld;

  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxY - minY);
  const innerW = MAP_W - MAP_PAD * 2;
  const innerH = MAP_H - MAP_PAD * 2;
  const scale = Math.min(innerW / worldW, innerH / worldH);
  const offsetX = MAP_PAD + (innerW - worldW * scale) / 2;
  const offsetY = MAP_PAD + (innerH - worldH * scale) / 2;

  return {
    bounds: { x: minX, y: minY, width: worldW, height: worldH },
    transform: { minX, minY, scale, offsetX, offsetY },
  };
}

export function BoardMinimap({ engine }: { engine: WhiteboardEngine }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);
  const transformRef = useRef<MinimapTransform | null>(null);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = 0;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
      const tw = Math.round(MAP_W * dpr);
      const th = Math.round(MAP_H * dpr);
      if (canvas.width !== tw || canvas.height !== th) {
        canvas.width = tw;
        canvas.height = th;
      }

      const palette = resolvePaletteFromElement(canvas);
      const { transform } = computeMinimapTransform(engine);
      transformRef.current = transform;

      const toMap = (wx: number, wy: number): Point => ({
        x: transform.offsetX + (wx - transform.minX) * transform.scale,
        y: transform.offsetY + (wy - transform.minY) * transform.scale,
      });

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, MAP_W, MAP_H);

      // Draw edges softly.
      ctx.save();
      ctx.strokeStyle = palette.lineStrong;
      ctx.lineWidth = 1;
      for (const routed of engine.getRoutedEdges().values()) {
        if (routed.points.length < 2) continue;
        const p0 = toMap(routed.start.x, routed.start.y);
        const p1 = toMap(routed.end.x, routed.end.y);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      ctx.restore();

      const selected = engine.getSelectedNodeIds();
      // Draw sections first, then foreground nodes.
      for (const node of engine.getNodes()) {
        const r = nodeRect(node);
        const p = toMap(r.x, r.y);
        const w = Math.max(3, r.width * transform.scale);
        const h = Math.max(2.5, r.height * transform.scale);
        const color = node.style.color ? palette.colors[node.style.color] : undefined;

        ctx.save();
        if (node.kind === 'section') {
          ctx.fillStyle = color ?? palette.panel;
          ctx.globalAlpha = 0.25;
          ctx.fillRect(p.x, p.y, w, h);
          ctx.globalAlpha = 0.65;
          ctx.strokeStyle = color ?? palette.lineStrong;
          ctx.lineWidth = 1;
          ctx.strokeRect(p.x, p.y, w, h);
        } else {
          ctx.fillStyle = selected.has(node.id) ? palette.accent : (color ?? palette.text2);
          ctx.globalAlpha = selected.has(node.id) ? 0.85 : (color ? 0.55 : 0.32);
          ctx.fillRect(p.x, p.y, w, h);
        }
        ctx.restore();
      }

      // Draw live viewport frame.
      const vp = engine.getViewport();
      const viewSize = engine.getViewSize();
      const visible = getVisibleWorldRect(vp, viewSize.width, viewSize.height, 0);
      const vpTL = toMap(visible.x, visible.y);
      const vpW = Math.max(8, visible.width * transform.scale);
      const vpH = Math.max(6, visible.height * transform.scale);

      ctx.save();
      ctx.fillStyle = palette.accentSoft;
      ctx.strokeStyle = palette.accent;
      ctx.lineWidth = 1.25;
      ctx.fillRect(vpTL.x, vpTL.y, vpW, vpH);
      ctx.strokeRect(vpTL.x, vpTL.y, vpW, vpH);
      ctx.restore();
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };

    draw();
    const unsubRender = engine.subscribeRender(schedule);
    const unsubUi = engine.subscribeUi(schedule);
    return () => {
      unsubRender();
      unsubUi();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [engine]);

  const panFromClientPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const tr = transformRef.current;
    if (!canvas || !tr) return;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const wx = tr.minX + (mx - tr.offsetX) / tr.scale;
    const wy = tr.minY + (my - tr.offsetY) / tr.scale;
    engine.panToWorldCenter({ x: wx, y: wy });
  };

  return (
    <div
      className="board-minimap"
      aria-label="画布小地图"
      onPointerDown={event => {
        event.stopPropagation();
        draggingRef.current = true;
        try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch {}
        panFromClientPoint(event.clientX, event.clientY);
      }}
      onPointerMove={event => {
        if (!draggingRef.current) return;
        event.stopPropagation();
        panFromClientPoint(event.clientX, event.clientY);
      }}
      onPointerUp={event => {
        if (!draggingRef.current) return;
        event.stopPropagation();
        draggingRef.current = false;
      }}
      onPointerCancel={() => { draggingRef.current = false; }}
    >
      <canvas ref={canvasRef} width={MAP_W} height={MAP_H} className="board-minimap-canvas" />
    </div>
  );
}
