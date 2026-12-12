import { Equal } from 'lucide-react';
import { useRef } from 'react';
import { dragTargetIndex } from './uiMath';

export interface DragState {
  from: number;
  to: number;
  h: number;
}

interface ReorderHandleProps {
  label: string;
  index: number;
  min: number;
  max: number;
  /** Height of the dragged row; measured on pointer down. */
  getRowHeight: () => number;
  onDragMove: (dy: number, d: DragState | null) => void;
  onMove: (from: number, to: number) => void;
  onRemove?: () => void;
  onStart?: () => void;
}

/** Drag handle for reordering a list row by pointer (touch or mouse) or with the arrow keys. */
export function ReorderHandle({ label, index, min, max, getRowHeight, onDragMove, onMove, onRemove, onStart }: ReorderHandleProps) {
  const start = useRef<{ y: number; id: number; h: number } | null>(null);
  return (
    <button
      type="button"
      aria-label={label}
      style={{ touchAction: 'none' }}
      className="flex h-11 w-11 shrink-0 cursor-grab items-center justify-center text-[#A09A8E] transition-colors hover:text-[#F4F1EA] active:cursor-grabbing active:text-[#D4AF6A]"
      onPointerDown={(e) => {
        e.stopPropagation();
        const h = getRowHeight();
        start.current = { y: e.clientY, id: e.pointerId, h };
        e.currentTarget.setPointerCapture?.(e.pointerId);
        onStart?.();
        onDragMove(0, { from: index, to: index, h });
      }}
      onPointerMove={(e) => {
        const d = start.current;
        if (d && d.id === e.pointerId) {
          const dy = e.clientY - d.y;
          onDragMove(dy, { from: index, to: dragTargetIndex(index, dy, d.h, min, max), h: d.h });
        }
      }}
      onPointerUp={(e) => {
        const d = start.current;
        start.current = null;
        if (!d || d.id !== e.pointerId) return;
        const to = dragTargetIndex(index, e.clientY - d.y, d.h, min, max);
        onDragMove(0, null);
        if (to !== index) onMove(index, to);
      }}
      onPointerCancel={() => {
        start.current = null;
        onDragMove(0, null);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowUp' && index > min) {
          e.preventDefault();
          onMove(index, index - 1);
        } else if (e.key === 'ArrowDown' && index < max) {
          e.preventDefault();
          onMove(index, index + 1);
        } else if ((e.key === 'Delete' || e.key === 'Backspace') && onRemove) {
          e.preventDefault();
          onRemove();
        }
      }}
    >
      <Equal className="h-5 w-5" strokeWidth={1.8} />
    </button>
  );
}
