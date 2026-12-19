import { rectsIntersect, type Rect } from './types';

const CELL_SIZE = 256;
const LARGE_SPAN_CELLS = 12;

/**
 * Zero-dependency spatial index combining a grid hash for ordinary items with a
 * direct overflow bucket for huge sections so viewport culling and hit-testing
 * stay fast without pulling external tree packages.
 */
export class SpatialIndex {
  private readonly rects = new Map<string, Rect>();
  private readonly cells = new Map<string, Set<string>>();
  private readonly itemCells = new Map<string, string[]>();
  private readonly large = new Set<string>();

  clear(): void {
    this.rects.clear();
    this.cells.clear();
    this.itemCells.clear();
    this.large.clear();
  }

  getRect(id: string): Rect | undefined {
    return this.rects.get(id);
  }

  upsert(id: string, rect: Rect): void {
    this.remove(id);
    const normalized: Rect = {
      x: rect.x,
      y: rect.y,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
    this.rects.set(id, normalized);

    const minCx = Math.floor(normalized.x / CELL_SIZE);
    const maxCx = Math.floor((normalized.x + normalized.width) / CELL_SIZE);
    const minCy = Math.floor(normalized.y / CELL_SIZE);
    const maxCy = Math.floor((normalized.y + normalized.height) / CELL_SIZE);

    if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > LARGE_SPAN_CELLS * LARGE_SPAN_CELLS) {
      this.large.add(id);
      return;
    }

    const keys: string[] = [];
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = `${cx}:${cy}`;
        keys.push(key);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = new Set();
          this.cells.set(key, bucket);
        }
        bucket.add(id);
      }
    }
    this.itemCells.set(id, keys);
  }

  remove(id: string): void {
    if (!this.rects.delete(id)) return;
    this.large.delete(id);
    const keys = this.itemCells.get(id);
    if (!keys) return;
    for (const key of keys) {
      const bucket = this.cells.get(key);
      if (!bucket) continue;
      bucket.delete(id);
      if (bucket.size === 0) this.cells.delete(key);
    }
    this.itemCells.delete(id);
  }

  rebuild(entries: Iterable<readonly [string, Rect]>): void {
    this.clear();
    for (const [id, rect] of entries) {
      this.upsert(id, rect);
    }
  }

  queryRect(area: Rect): string[] {
    const minCx = Math.floor(area.x / CELL_SIZE);
    const maxCx = Math.floor((area.x + area.width) / CELL_SIZE);
    const minCy = Math.floor(area.y / CELL_SIZE);
    const maxCy = Math.floor((area.y + area.height) / CELL_SIZE);
    const seen = new Set<string>();
    const results: string[] = [];

    const check = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const rect = this.rects.get(id);
      if (rect && rectsIntersect(rect, area)) results.push(id);
    };

    for (const id of this.large) check(id);

    // If the query viewport is huge (zoomed far out), scanning rects directly is cheaper than enumerating thousands of cells.
    if ((maxCx - minCx + 1) * (maxCy - minCy + 1) > 400) {
      for (const id of this.rects.keys()) check(id);
      return results;
    }

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const bucket = this.cells.get(`${cx}:${cy}`);
        if (!bucket) continue;
        for (const id of bucket) check(id);
      }
    }
    return results;
  }

  queryPoint(x: number, y: number, margin = 0): string[] {
    return this.queryRect({
      x: x - margin,
      y: y - margin,
      width: margin * 2,
      height: margin * 2,
    });
  }
}
