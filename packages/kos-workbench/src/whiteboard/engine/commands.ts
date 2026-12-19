import type { SceneEdge, SceneNode } from './types';

export interface SceneSnapshot {
  nodes: SceneNode[];
  edges: SceneEdge[];
}

export interface HistoryEntry {
  label: string;
  mergeKey?: string;
  timestamp: number;
  before: SceneSnapshot;
  after: SceneSnapshot;
}

const MAX_HISTORY = 100;
const DEFAULT_MERGE_WINDOW_MS = 1200;

export function cloneSceneSnapshot(nodes: readonly SceneNode[], edges: readonly SceneEdge[]): SceneSnapshot {
  return {
    nodes: nodes.map(n => ({
      ...n,
      style: { ...n.style },
      ...(n.card ? { card: { ...n.card } } : {}),
      ...(n.points ? { points: n.points.map(p => ({ ...p })) } : {}),
      ...(n.extra ? { extra: { ...n.extra } } : {}),
    })),
    edges: edges.map(e => ({
      ...e,
      style: { ...e.style },
      ...(e.waypoints ? { waypoints: e.waypoints.map(p => ({ ...p })) } : {}),
      ...(e.curveOffset ? { curveOffset: { ...e.curveOffset } } : {}),
      ...(e.extra ? { extra: { ...e.extra } } : {}),
    })),
  };
}

/**
 * Command history stack with `mergeLast` transaction coalescing so continuous typing,
 * opacity slider drags, or incremental nudges fold into a single Undo step instead of
 * exhausting the stack.
 */
export class HistoryStack {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoCount(): number {
    return this.undoStack.length;
  }

  get redoCount(): number {
    return this.redoStack.length;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  record(
    label: string,
    before: SceneSnapshot,
    after: SceneSnapshot,
    options?: { mergeKey?: string; now?: number; mergeWindowMs?: number },
  ): void {
    const now = options?.now ?? Date.now();
    const windowMs = options?.mergeWindowMs ?? DEFAULT_MERGE_WINDOW_MS;
    const mergeKey = options?.mergeKey;
    const top = this.undoStack.at(-1);

    if (mergeKey && top && top.mergeKey === mergeKey && now - top.timestamp <= windowMs) {
      top.after = after;
      top.timestamp = now;
      this.redoStack = [];
      return;
    }

    this.undoStack.push({ label, mergeKey, timestamp: now, before, after });
    if (this.undoStack.length > MAX_HISTORY) {
      this.undoStack.splice(0, this.undoStack.length - MAX_HISTORY);
    }
    this.redoStack = [];
  }

  undo(): SceneSnapshot | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push(entry);
    return cloneSceneSnapshot(entry.before.nodes, entry.before.edges);
  }

  redo(): SceneSnapshot | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push(entry);
    return cloneSceneSnapshot(entry.after.nodes, entry.after.edges);
  }
}
