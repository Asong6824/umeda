import { useEffect, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '@/lib/utils';

export interface WorkResizeHandleProps {
  label: string;
  value: number;
  min: number;
  max: number;
  isDragging: boolean;
  /** True when the handle sits on the left edge of a right-hand pane (ArrowLeft widens). */
  invert?: boolean;
  className?: string;
  style?: CSSProperties;
  onDragStart(event: ReactPointerEvent): void;
  onReset(): void;
  onChange(next: number): void;
}

/**
 * Vertical drag-to-resize separator shared by all split columns on the Work page.
 * Keeps an 8px hit target centered on the 1px border, highlights cleanly on hover/drag/focus,
 * stops pointer propagation so timeline drag-pan never collides, and supports double-click reset + keyboard stepping.
 */
export function WorkResizeHandle({
  label,
  value,
  min,
  max,
  isDragging,
  invert = false,
  className,
  style,
  onDragStart,
  onReset,
  onChange,
}: WorkResizeHandleProps) {
  useEffect(() => {
    if (!isDragging) return;
    document.body.classList.add('resizing-pane');
    return () => { document.body.classList.remove('resizing-pane'); };
  }, [isDragging]);

  const handlePointerDown = (event: ReactPointerEvent) => {
    event.stopPropagation();
    onDragStart(event);
  };

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 48 : 16;
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      const delta = (invert ? -direction : direction) * step;
      onChange(Math.min(max, Math.max(min, value + delta)));
    } else if (event.key === 'Enter' || event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      style={style}
      onPointerDown={handlePointerDown}
      onDoubleClick={event => { event.stopPropagation(); onReset(); }}
      onKeyDown={handleKeyDown}
      className={cn(
        'group/resize absolute inset-y-0 z-30 w-2 cursor-col-resize touch-none select-none focus-visible:outline-none',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors',
          isDragging
            ? 'bg-[var(--focus-ring)]'
            : 'bg-transparent group-hover/resize:bg-[var(--text-tertiary)] group-focus-visible/resize:bg-[var(--focus-ring)]',
        )}
      />
    </div>
  );
}
