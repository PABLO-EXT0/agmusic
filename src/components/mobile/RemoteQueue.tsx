import { Check, ChevronDown, Equal, ListMusic, Save, Trash2, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useRemoteControlStore } from '../../stores/useRemoteControlStore';
import type { Track } from '../../types';
import { formatDurationMs } from '../shared/format';
import { remoteHaptic } from './remoteHaptics';
import { RemoteArt } from './RemoteArt';
import { RemoteSheet } from './RemoteSheet';
import { RemoteSnackbar } from './RemoteSnackbar';
import { useLivePositionMs } from './useRemoteLive';
import {
  clampRowSwipe,
  dragShiftRows,
  dragTargetIndex,
  formatRemainingLong,
  playNextTarget,
  rowSwipeAction,
  summarizeQueue,
} from './remoteMath';

// Kept for backward compatibility with earlier tests/callers.
export const SWIPE_REMOVE_THRESHOLD = 80;
export const SWIPE_MAX = 120;

/** Clamp a horizontal drag to leftward-only movement. */
export function clampSwipe(dx: number): number {
  return Math.max(-SWIPE_MAX, Math.min(0, dx));
}

/** True when a released swipe is far enough left to remove the row. */
export function shouldRemoveOnSwipe(dx: number): boolean {
  return dx <= -SWIPE_REMOVE_THRESHOLD;
}

interface Removed {
  track: Track;
  index: number;
  key: number;
}

/** Desktop queue: header summary, queue actions, drag-to-reorder, swipe rows, Undo after remove. All edits carry the queue revision. */
export function RemoteQueue() {
  const snapshot = useRemoteControlStore((s) => s.snapshot);
  const staleNotice = useRemoteControlStore((s) => s.staleNotice);
  const playIndex = useRemoteControlStore((s) => s.playIndex);
  const reorder = useRemoteControlStore((s) => s.reorder);
  const removeAt = useRemoteControlStore((s) => s.removeAt);
  const clearQueue = useRemoteControlStore((s) => s.clearQueue);
  const clearPlayed = useRemoteControlStore((s) => s.clearPlayed);
  const restoreRemoved = useRemoteControlStore((s) => s.restoreRemoved);
  const saveQueueAsPlaylist = useRemoteControlStore((s) => s.saveQueueAsPlaylist);
  const positionMs = useLivePositionMs(snapshot ?? null, 5000);

  const [removed, setRemoved] = useState<Removed | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPlayed, setShowPlayed] = useState(false);
  const [drag, setDrag] = useState<{ from: number; to: number; h: number } | null>(null);
  const keyRef = useRef(0);

  const queue = snapshot?.queue ?? [];
  const current = snapshot?.currentIndex ?? null;
  const summary = summarizeQueue(queue, current, positionMs);
  const playedCount = current !== null ? Math.max(0, current) : 0;
  const upNextStart = current === null ? 0 : current + 1;

  const remove = useCallback(
    (index: number) => {
      const track = queue[index];
      if (!track) return;
      remoteHaptic('remove');
      keyRef.current += 1;
      setRemoved({ track, index, key: keyRef.current });
      void removeAt(index);
    },
    [queue, removeAt],
  );

  const playNext = useCallback(
    (index: number) => {
      const to = playNextTarget(index, current);
      remoteHaptic('tap');
      if (to !== null) {
        void reorder(index, to);
      }
    },
    [current, reorder],
  );

  const renderRow = (track: Track, index: number, opts: { draggable: boolean; played?: boolean }) => (
    <QueueRow
      key={`${track.pluginId}:${track.id}:${index}`}
      track={track}
      index={index}
      played={opts.played}
      draggable={opts.draggable}
      dragMin={upNextStart}
      dragMax={queue.length - 1}
      shiftPx={drag ? dragShiftRows(index, drag.from, drag.to) * drag.h : 0}
      onDrag={setDrag}
      onPlay={() => void playIndex(index)}
      onRemove={() => remove(index)}
      onPlayNext={() => playNext(index)}
      onMove={(from, to) => {
        remoteHaptic('tap');
        void reorder(from, to);
      }}
    />
  );

  return (
    <div className="relative px-3 pb-3 pt-2">
      <header className="px-2 pt-1">
        <h2 className="text-[26px] font-bold leading-tight tracking-tight text-[#F4F1EA]">Queue</h2>
        <p className="mt-0.5 text-[13px] text-[#A09A8E]">
          {summary.left} {summary.left === 1 ? 'track' : 'tracks'} left
          {queue.length > 0 && <> · {formatRemainingLong(summary.remainingMs)}</>}
        </p>
      </header>

      <div className="-mx-3 flex gap-2 overflow-x-auto px-5 pb-1 pt-3 [scrollbar-width:none]">
        <button
          type="button"
          disabled={queue.length === 0}
          onClick={() => setSaving(true)}
          className="press flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] px-3.5 text-[12.5px] text-[#D4AF6A] disabled:opacity-40"
        >
          <Save className="h-4 w-4" strokeWidth={1.6} />
          Save as playlist
        </button>
        <button
          type="button"
          disabled={playedCount === 0}
          onClick={() => {
            remoteHaptic('remove');
            void clearPlayed();
          }}
          className="press flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-[rgba(244,241,234,0.14)] bg-[#131210] px-3.5 text-[12.5px] text-[#F4F1EA] disabled:opacity-40"
        >
          <Check className="h-4 w-4" strokeWidth={1.6} />
          Clear played
        </button>
        <button
          type="button"
          disabled={queue.length === 0}
          onClick={() => {
            remoteHaptic('remove');
            void clearQueue();
          }}
          className="press flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border border-[rgba(217,107,107,0.4)] bg-[#131210] px-3.5 text-[12.5px] text-[#D96B6B] disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" strokeWidth={1.6} />
          Clear queue
        </button>
      </div>

      {staleNotice && (
        <p role="status" className="mt-2 rounded-[12px] bg-[#131210] px-3 py-2 text-xs text-[#D4A359]">
          The queue changed on the desktop. Showing the latest version; try again.
        </p>
      )}

      {queue.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-sm text-[#6D685E]">
          <ListMusic className="h-8 w-8" strokeWidth={1.5} />
          The desktop queue is empty.
        </div>
      ) : (
        <>
          {playedCount > 0 && (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={showPlayed}
                onClick={() => setShowPlayed((v) => !v)}
                className="press flex min-h-9 items-center gap-1 px-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]"
              >
                Played · {playedCount}
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${showPlayed ? 'rotate-180' : ''}`}
                  strokeWidth={1.8}
                />
              </button>
              {showPlayed && (
                <ul className="space-y-0.5">
                  {queue.slice(0, playedCount).map((t, i) => renderRow(t, i, { draggable: false, played: true }))}
                </ul>
              )}
            </div>
          )}

          {current !== null && queue[current] && (
            <div className="mt-3 flex items-center gap-3 rounded-[18px] border border-[rgba(212,175,106,0.36)] bg-[#131210] p-2.5">
              <RemoteArt kind="current" id={queue[current].id} className="h-12 w-12 shrink-0 rounded-[12px]" />
              <span className="min-w-0 flex-1">
                <span className="block text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#D4AF6A]">Now playing</span>
                <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{queue[current].title}</span>
              </span>
              <span className="pr-1 text-xs tabular-nums text-[#6D685E]">{formatDurationMs(queue[current].durationMs)}</span>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between px-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]">Up next</h3>
            <span className="text-xs tabular-nums text-[#6D685E]">
              {summary.left} {summary.left === 1 ? 'track' : 'tracks'}
            </span>
          </div>
          <ul className="mt-1 space-y-0.5">
            {queue.slice(upNextStart).map((t, i) => renderRow(t, upNextStart + i, { draggable: true }))}
          </ul>
        </>
      )}

      {saving && (
        <SaveSheet
          onClose={() => setSaving(false)}
          onSave={async (name) => {
            setSaving(false);
            const ok = await saveQueueAsPlaylist(name);
            if (ok) {
              remoteHaptic('tap');
              setNote(`Saved playlist "${name}"`);
            }
          }}
        />
      )}

      <div className="pointer-events-none sticky bottom-2 z-20 mt-2 space-y-2">
        {note && <RemoteSnackbar message={note} onDismiss={() => setNote(null)} />}
        {removed && (
          <RemoteSnackbar
            key={removed.key}
            message={`Removed "${removed.track.title}"`}
            actionLabel="Undo"
            onAction={() => {
              const r = removed;
              setRemoved(null);
              remoteHaptic('tap');
              void restoreRemoved(r.track, r.index);
            }}
            onDismiss={() => setRemoved(null)}
          />
        )}
      </div>
    </div>
  );
}

function SaveSheet({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(() => `Queue ${new Date().toLocaleDateString()}`);
  const trimmed = name.trim();
  return (
    <RemoteSheet label="Save as playlist" onClose={onClose}>
      <h3 className="px-2 pb-3 text-base font-semibold text-[#F4F1EA]">Save queue as playlist</h3>
      <input
        aria-label="Playlist name"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        className="min-h-12 w-full rounded-[14px] border border-[rgba(244,241,234,0.14)] bg-[#131210] px-4 text-base text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
      />
      <button
        type="button"
        disabled={!trimmed}
        onClick={() => onSave(trimmed)}
        className="press mt-3 min-h-12 w-full rounded-[14px] bg-[#D4AF6A] text-base font-semibold text-[#14110A] disabled:opacity-40"
      >
        Save
      </button>
    </RemoteSheet>
  );
}

interface QueueRowProps {
  track: Track;
  index: number;
  played?: boolean;
  draggable: boolean;
  dragMin: number;
  dragMax: number;
  /** Vertical shift while a sibling is dragged over this row. */
  shiftPx: number;
  onDrag: (d: { from: number; to: number; h: number } | null) => void;
  onPlay: () => void;
  onRemove: () => void;
  onPlayNext: () => void;
  onMove: (from: number, to: number) => void;
}

function QueueRow({ track, index, played, draggable, dragMin, dragMax, shiftPx, onDrag, onPlay, onRemove, onPlayNext, onMove }: QueueRowProps) {
  const [offset, setOffset] = useState(0);
  const [dragDy, setDragDy] = useState<number | null>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  const horizontal = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const dragStart = useRef<{ y: number; id: number; h: number } | null>(null);

  const reset = () => {
    start.current = null;
    horizontal.current = false;
    setOffset(0);
  };

  const dragging = dragDy !== null;

  return (
    <li
      ref={rowRef}
      data-testid="queue-li"
      className={`relative overflow-hidden rounded-[14px] ${dragging ? 'z-10' : ''}`}
      style={{
        transform: dragging ? `translateY(${dragDy}px)` : shiftPx ? `translateY(${shiftPx}px)` : undefined,
        transition: dragging ? 'none' : 'transform var(--dur-fast) var(--ease-vesper)',
      }}
    >
      <div
        className="absolute inset-y-0 left-0 flex w-28 items-center gap-1.5 bg-[rgba(212,175,106,0.14)] pl-4 text-[13px] font-medium text-[#D4AF6A]"
        aria-hidden="true"
      >
        Play next
      </div>
      <div
        className="absolute inset-y-0 right-0 flex w-28 items-center justify-end gap-1.5 bg-[rgba(217,107,107,0.16)] pr-4 text-[13px] font-medium text-[#D96B6B]"
        aria-hidden="true"
      >
        Remove <Trash2 className="h-4 w-4" strokeWidth={1.6} />
      </div>
      <div
        data-testid="queue-row"
        style={{
          transform: `translateX(${offset}px)`,
          touchAction: 'pan-y',
          transition: start.current ? 'none' : 'transform var(--dur-fast) var(--ease-vesper)',
          minHeight: 'var(--row-h)',
        }}
        className={`relative flex items-center gap-1 rounded-[14px] bg-[#0A0A09] ${dragging ? 'bg-[#1C1B18] shadow-[0_10px_30px_-10px_#000]' : ''} ${
          played ? 'opacity-55' : ''
        }`}
        onPointerDown={(e) => {
          if (e.pointerType === 'mouse' || dragStart.current) return;
          start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        }}
        onPointerMove={(e) => {
          const st = start.current;
          if (!st || st.id !== e.pointerId) return;
          const dx = e.clientX - st.x;
          const dy = e.clientY - st.y;
          if (!horizontal.current) {
            if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy)) return;
            horizontal.current = true;
          }
          setOffset(clampRowSwipe(dx));
        }}
        onPointerUp={() => {
          const final = offset;
          const wasSwipe = horizontal.current;
          reset();
          if (!wasSwipe) return;
          const action = rowSwipeAction(final);
          if (action === 'remove') onRemove();
          else if (action === 'playNext' && !played) onPlayNext();
        }}
        onPointerCancel={reset}
      >
        <button
          type="button"
          onClick={onPlay}
          className="press flex min-w-0 flex-1 items-center gap-3 rounded-[14px] p-2 text-left"
        >
          <RemoteArt kind="track" pluginId={track.pluginId} id={track.id} className="h-11 w-11 shrink-0 rounded-[10px]" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{track.title}</span>
            <span className="block truncate text-[13px] text-[#A09A8E]">{track.artists.join(', ')}</span>
          </span>
        </button>
        {draggable ? (
          <button
            type="button"
            aria-label={`Reorder ${track.title}`}
            style={{ touchAction: 'none' }}
            className="flex h-11 w-11 shrink-0 items-center justify-center text-[#A09A8E] active:text-[#D4AF6A]"
            onPointerDown={(e) => {
              e.stopPropagation();
              const h = rowRef.current?.offsetHeight ?? 0;
              dragStart.current = { y: e.clientY, id: e.pointerId, h };
              e.currentTarget.setPointerCapture?.(e.pointerId);
              remoteHaptic('tap');
              setDragDy(0);
            }}
            onPointerMove={(e) => {
              const d = dragStart.current;
              if (d && d.id === e.pointerId) {
                const dy = e.clientY - d.y;
                setDragDy(dy);
                onDrag({ from: index, to: dragTargetIndex(index, dy, d.h, dragMin, dragMax), h: d.h });
              }
            }}
            onPointerUp={(e) => {
              const d = dragStart.current;
              dragStart.current = null;
              if (!d || d.id !== e.pointerId) return;
              const to = dragTargetIndex(index, e.clientY - d.y, d.h, dragMin, dragMax);
              setDragDy(null);
              onDrag(null);
              if (to !== index) onMove(index, to);
            }}
            onPointerCancel={() => {
              dragStart.current = null;
              setDragDy(null);
              onDrag(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' && index > dragMin) {
                e.preventDefault();
                onMove(index, index - 1);
              } else if (e.key === 'ArrowDown' && index < dragMax) {
                e.preventDefault();
                onMove(index, index + 1);
              } else if (e.key === 'Delete' || e.key === 'Backspace') {
                e.preventDefault();
                onRemove();
              }
            }}
          >
            <Equal className="h-5 w-5" strokeWidth={1.8} />
          </button>
        ) : (
          <button
            type="button"
            aria-label={`Remove ${track.title} from queue`}
            onClick={onRemove}
            className="flex h-11 w-11 shrink-0 items-center justify-center text-[#6D685E] active:text-[#D96B6B]"
          >
            <X className="h-4 w-4" strokeWidth={1.6} />
          </button>
        )}
      </div>
    </li>
  );
}
