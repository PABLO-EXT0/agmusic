import { Check, ChevronDown, ListMusic, Save, Trash2, X } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Track } from '../../types';
import { pulse } from '../../utils/pulse';
import { ActionSheet } from './ActionSheet';
import { formatDurationMs } from './format';
import { ReorderHandle, type DragState } from './ReorderHandle';
import { Snackbar } from './Snackbar';
import { SwipeRow } from './SwipeRow';
import { dragShiftRows, formatRemainingLong, playedDropIndex, playNextTarget, summarizeQueue } from './uiMath';

export type QueueArtKind = 'current' | 'track';

export interface QueueListProps {
  queue: Track[];
  /** Index of the playing track, or null. */
  currentIndex: number | null;
  positionMs: number;
  /** Shown when an edit was rejected because the queue changed elsewhere (remote). */
  staleNotice?: boolean;
  renderArt: (track: Track, kind: QueueArtKind, className: string) => ReactNode;
  onPlayIndex: (index: number) => void;
  onReorder: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  /** Undo for a removal: put `track` back at `index`. */
  onRestore: (track: Track, index: number) => void;
  onClearPlayed: () => void;
  onClearQueue: () => void;
  /** Resolves true when saved. Omit to hide "Save as playlist". */
  onSave?: (name: string) => Promise<boolean>;
  /** Hide the big title + summary header (when embedded in another screen). */
  compact?: boolean;
  emptyText?: string;
  /** Right-aligned controls in the header row (desktop shuffle, etc.). */
  headerActions?: ReactNode;
}

interface Removed {
  track: Track;
  index: number;
  key: number;
}

const chipBase = 'press flex h-[34px] shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] transition-colors disabled:opacity-40';

/**
 * Queue screen body shared by the phone remote, the local phone queue and the desktop queue:
 * summary, Save / Clear played / Clear queue, played group, now-playing card, and the up-next list
 * with swipe actions, drag reorder and an Undo snackbar.
 */
export function QueueList(props: QueueListProps) {
  const {
    queue,
    currentIndex: current,
    positionMs,
    staleNotice,
    renderArt,
    onPlayIndex,
    onReorder,
    onRemove,
    onRestore,
    onClearPlayed,
    onClearQueue,
    onSave,
    compact,
    emptyText = 'The queue is empty.',
    headerActions,
  } = props;
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showPlayed, setShowPlayed] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const keyRef = useRef(0);
  const upNextRef = useRef<HTMLUListElement>(null);

  const summary = summarizeQueue(queue, current, positionMs);
  const playedCount = current !== null ? Math.max(0, current) : 0;
  const upNextStart = current === null ? 0 : current + 1;

  const remove = useCallback(
    (index: number) => {
      const track = queue[index];
      if (!track) return;
      pulse('remove');
      keyRef.current += 1;
      setRemoved({ track, index, key: keyRef.current });
      onRemove(index);
    },
    [queue, onRemove],
  );

  const playNext = useCallback(
    (index: number) => {
      const to = playNextTarget(index, current);
      pulse('tap');
      if (to !== null) {
        onReorder(index, to);
      }
    },
    [current, onReorder],
  );

  /** Drop slot (final queue index) for a played track dragged to pointer `y`; null outside Up next. */
  const playedDropTarget = (y: number): number | null => {
    const rows = Array.from(upNextRef.current?.children ?? []);
    return playedDropIndex(
      rows.map((r) => r.getBoundingClientRect()),
      y,
      upNextStart,
    );
  };

  const draggingPlayed = drag !== null && current !== null && drag.from < current;
  /** Row that shows the drop line while a played track is dragged over Up next. */
  const dropLine = (index: number): 'top' | 'bottom' | undefined => {
    if (!draggingPlayed || !drag || drag.to === drag.from || current === null) return undefined;
    if (drag.to === current && index === upNextStart) return 'top';
    if (drag.to > current && index === drag.to) return 'bottom';
    return undefined;
  };

  const renderRow = (track: Track, index: number, opts: { draggable: boolean; played?: boolean }) => (
    <QueueRow
      key={`${track.pluginId}:${track.id}:${index}`}
      track={track}
      index={index}
      played={opts.played}
      draggable={opts.draggable}
      dragMin={upNextStart}
      dragMax={queue.length - 1}
      dropLine={dropLine(index)}
      resolveTarget={opts.played ? (y) => playedDropTarget(y) : undefined}
      onRequeue={opts.played && current !== null ? () => playNext(index) : undefined}
      shiftPx={drag && !draggingPlayed ? dragShiftRows(index, drag.from, drag.to) * drag.h : 0}
      renderArt={renderArt}
      onDrag={setDrag}
      onPlay={() => onPlayIndex(index)}
      onRemove={() => remove(index)}
      onPlayNext={() => playNext(index)}
      onMove={(from, to) => {
        pulse('tap');
        onReorder(from, to);
      }}
    />
  );

  return (
    <div className="relative px-3 pb-3 pt-2 md:px-0">
      {!compact && (
        <header className="flex items-end justify-between gap-3 px-2 pt-1 md:px-0">
          <div>
            <h2 className="text-[26px] font-bold leading-tight tracking-tight text-[#F4F1EA] md:text-[32px]">Queue</h2>
            <p className="mt-0.5 text-[13px] text-[#A09A8E]">
              {summary.left} {summary.left === 1 ? 'track' : 'tracks'} left
              {queue.length > 0 && <> · {formatRemainingLong(summary.remainingMs)}</>}
            </p>
          </div>
          {headerActions}
        </header>
      )}

      <div className="flex flex-wrap gap-2 px-2 pb-1 pt-3 md:px-0">
        {onSave && (
          <button
            type="button"
            disabled={queue.length === 0}
            onClick={() => setSaving(true)}
            className={`${chipBase} border-[rgba(212,175,106,0.36)] bg-[rgba(212,175,106,0.14)] text-[#D4AF6A] hover:bg-[rgba(212,175,106,0.2)]`}
          >
            <Save className="h-4 w-4" strokeWidth={1.6} />
            Save as playlist
          </button>
        )}
        <button
          type="button"
          disabled={playedCount === 0}
          onClick={() => {
            pulse('remove');
            onClearPlayed();
          }}
          className={`${chipBase} border-[rgba(244,241,234,0.14)] bg-[#131210] text-[#F4F1EA] hover:bg-[#1C1B18]`}
        >
          <Check className="h-4 w-4" strokeWidth={1.6} />
          Clear played
        </button>
        <button
          type="button"
          disabled={queue.length === 0}
          onClick={() => {
            pulse('remove');
            onClearQueue();
          }}
          className={`${chipBase} border-[rgba(217,107,107,0.4)] bg-[#131210] text-[#D96B6B] hover:bg-[rgba(217,107,107,0.1)]`}
        >
          <Trash2 className="h-4 w-4" strokeWidth={1.6} />
          Clear queue
        </button>
      </div>

      {staleNotice && (
        <p role="status" className="mt-2 rounded-[var(--r-row)] bg-[#131210] px-3 py-2 text-xs text-[#D4A359]">
          The queue changed on the desktop. Showing the latest version; try again.
        </p>
      )}

      {queue.length === 0 ? (
        <div className="flex flex-col items-center gap-2 p-10 text-sm text-[#6D685E]">
          <ListMusic className="h-8 w-8" strokeWidth={1.5} />
          {emptyText}
        </div>
      ) : (
        <>
          {playedCount > 0 && (
            <div className="mt-2">
              <button
                type="button"
                aria-expanded={showPlayed}
                onClick={() => setShowPlayed((v) => !v)}
                className="press -my-1 flex min-h-11 items-center gap-1 px-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E] hover:text-[#A09A8E]"
              >
                Played · {playedCount}
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showPlayed ? 'rotate-180' : ''}`} strokeWidth={1.8} />
              </button>
              {showPlayed && (
                <ul className="space-y-0.5">
                  {queue.slice(0, playedCount).map((t, i) => renderRow(t, i, { draggable: true, played: true }))}
                </ul>
              )}
            </div>
          )}

          {current !== null && queue[current] && (
            <div className="mt-3 flex items-center gap-3 rounded-[var(--r-card)] border border-[rgba(212,175,106,0.36)] bg-[#131210] p-2.5 shadow-[var(--shadow-glow)]">
              {renderArt(queue[current], 'current', 'h-12 w-12 shrink-0 rounded-[12px]')}
              <span className="min-w-0 flex-1">
                <span className="block text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#D4AF6A]">Now playing</span>
                <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{queue[current].title}</span>
              </span>
              <span className="pr-1 text-xs tabular-nums text-[#6D685E]">{formatDurationMs(queue[current].durationMs)}</span>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between px-2 md:px-0">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#6D685E]">Up next</h3>
            <span className="text-xs tabular-nums text-[#6D685E]">
              {summary.left} {summary.left === 1 ? 'track' : 'tracks'}
            </span>
          </div>
          <ul ref={upNextRef} className="mt-1 space-y-0.5" aria-label="Up next">
            {queue.slice(upNextStart).map((t, i) => renderRow(t, upNextStart + i, { draggable: true }))}
          </ul>
        </>
      )}

      {saving && onSave && (
        <SaveSheet
          onClose={() => setSaving(false)}
          onSave={async (name) => {
            setSaving(false);
            const ok = await onSave(name);
            if (ok) {
              pulse('tap');
              setNote(`Saved playlist "${name}"`);
            }
          }}
        />
      )}

      <div className="pointer-events-none sticky bottom-2 z-20 mt-2 space-y-2">
        {note && <Snackbar message={note} onDismiss={() => setNote(null)} />}
        {removed && (
          <Snackbar
            key={removed.key}
            message={`Removed "${removed.track.title}"`}
            actionLabel="Undo"
            onAction={() => {
              const r = removed;
              setRemoved(null);
              pulse('tap');
              onRestore(r.track, r.index);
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
    <ActionSheet label="Save as playlist" onClose={onClose}>
      <h3 className="px-2 pb-3 text-base font-semibold text-[#F4F1EA]">Save queue as playlist</h3>
      <input
        aria-label="Playlist name"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
        className="min-h-12 w-full rounded-[var(--r-row)] border border-[rgba(244,241,234,0.14)] bg-[#131210] px-4 text-base text-[#F4F1EA] outline-none focus:border-[rgba(212,175,106,0.5)]"
      />
      <button
        type="button"
        disabled={!trimmed}
        onClick={() => onSave(trimmed)}
        className="press mt-3 min-h-12 w-full rounded-[var(--r-row)] bg-[#D4AF6A] text-base font-semibold text-[#14110A] disabled:opacity-40"
      >
        Save
      </button>
    </ActionSheet>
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
  renderArt: QueueListProps['renderArt'];
  onDrag: (d: DragState | null) => void;
  onPlay: () => void;
  onRemove: () => void;
  onPlayNext: () => void;
  onMove: (from: number, to: number) => void;
  dropLine?: 'top' | 'bottom';
  /** Played rows: pointer Y -> drop slot in Up next (or null). */
  resolveTarget?: (clientY: number) => number | null;
  onRequeue?: () => void;
}

function QueueRow({ track, index, played, draggable, dragMin, dragMax, shiftPx, dropLine, resolveTarget, onRequeue, renderArt, onDrag, onPlay, onRemove, onPlayNext, onMove }: QueueRowProps) {
  const [dragDy, setDragDy] = useState<number | null>(null);
  const rowRef = useRef<HTMLLIElement>(null);
  const dragging = dragDy !== null;

  return (
    <SwipeRow
      ref={rowRef}
      onSwipeRemove={onRemove}
      onSwipePlayNext={played ? undefined : onPlayNext}
      className={`${dragging ? 'z-10' : ''} ${dropLine === 'top' ? 'shadow-[inset_0_2px_0_#D4AF6A]' : dropLine === 'bottom' ? 'shadow-[inset_0_-2px_0_#D4AF6A]' : ''}`}
      style={{
        transform: dragging ? `translateY(${dragDy}px)` : shiftPx ? `translateY(${shiftPx}px)` : undefined,
        transition: dragging ? 'none' : 'transform var(--dur-fast) var(--ease-vesper)',
      }}
      surfaceClassName={`${dragging ? '!bg-[#1C1B18] shadow-[var(--shadow-pop)]' : 'hover:bg-[#131210]'} `}
    >
      <button type="button" onClick={onPlay} className="press flex min-w-0 flex-1 items-center gap-3 rounded-[var(--r-row)] p-2 text-left">
        <span className={`flex min-w-0 flex-1 items-center gap-3 ${played ? 'opacity-55' : ''}`}>
        {renderArt(track, 'track', 'h-11 w-11 shrink-0 rounded-[10px]')}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold text-[#F4F1EA]">{track.title}</span>
          <span className="block truncate text-[13px] text-[#A09A8E]">{track.artists.join(', ')}</span>
        </span>
        <span className="hidden pr-1 text-xs tabular-nums text-[#6D685E] md:block">{formatDurationMs(track.durationMs)}</span>
        </span>
      </button>
      {played && (
        <button
          type="button"
          aria-label={`Remove ${track.title} from queue`}
          onClick={onRemove}
          className="flex h-11 w-9 shrink-0 items-center justify-center text-[#6D685E] hover:text-[#D96B6B] active:text-[#D96B6B]"
        >
          <X className="h-4 w-4" strokeWidth={1.6} />
        </button>
      )}
      {draggable && !played && (
        <button
          type="button"
          aria-label={`Remove ${track.title} from queue`}
          onClick={onRemove}
          className="hidden h-11 w-9 shrink-0 items-center justify-center text-[#6D685E] transition-colors hover:text-[#D96B6B] md:flex"
        >
          <X className="h-4 w-4" strokeWidth={1.6} />
        </button>
      )}
      {draggable ? (
        <ReorderHandle
          label={played ? `Move ${track.title} to up next` : `Reorder ${track.title}`}
          index={index}
          min={played ? index : dragMin}
          max={played ? index : dragMax}
          resolveTarget={resolveTarget ? (y) => resolveTarget(y) : undefined}
          onRequeue={onRequeue}
          getRowHeight={() => rowRef.current?.offsetHeight ?? 0}
          onStart={() => pulse('tap')}
          onDragMove={(dy, d) => {
            setDragDy(d ? dy : null);
            onDrag(d);
          }}
          onMove={onMove}
          onRemove={onRemove}
        />
      ) : (
        <button
          type="button"
          aria-label={`Remove ${track.title} from queue`}
          onClick={onRemove}
          className="flex h-11 w-11 shrink-0 items-center justify-center text-[#6D685E] hover:text-[#D96B6B] active:text-[#D96B6B]"
        >
          <X className="h-4 w-4" strokeWidth={1.6} />
        </button>
      )}
    </SwipeRow>
  );
}
