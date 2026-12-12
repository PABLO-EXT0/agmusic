import type { Track } from '../../types';

// Pure helpers for the phone remote UI (waveform, gestures, queue math). No React, no DOM.

/** FNV-1a hash of a string to an unsigned 32-bit integer. */
function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const WAVE_BARS = 56;
const WAVE_MIN = 0.14;

/**
 * Decorative waveform heights (0.14..1) derived only from `seed` (the track id), so a track always
 * looks the same. Not real audio data: a slow envelope plus noise gives a believable shape.
 */
export function generateWaveform(seed: string, count: number = WAVE_BARS): number[] {
  const n = Math.max(1, Math.floor(count));
  const rand = rng(hash32(seed || 'vesper'));
  const phase = rand() * Math.PI * 2;
  const freq = 1.5 + rand() * 2.5;
  const bars: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = n === 1 ? 0 : i / (n - 1);
    const envelope = 0.55 + 0.3 * Math.sin(phase + t * Math.PI * freq);
    // Fade the very ends a little so the bar reads as a clip.
    const edge = Math.min(1, 0.55 + Math.min(t, 1 - t) * 6);
    const v = (envelope * 0.7 + rand() * 0.45) * edge;
    bars.push(Math.round(Math.min(1, Math.max(WAVE_MIN, v)) * 1000) / 1000);
  }
  return bars;
}

/** How many of `count` bars are "played" at `positionMs`. */
export function playedBars(positionMs: number, durationMs: number, count: number): number {
  if (!(durationMs > 0)) {
    return 0;
  }
  const ratio = Math.min(1, Math.max(0, positionMs / durationMs));
  return Math.round(ratio * count);
}

/** Playback position (ms) for a pointer at `x` over a bar spanning [left, left + width]. */
export function seekFromPointer(x: number, left: number, width: number, durationMs: number): number {
  if (!(width > 0) || !(durationMs > 0)) {
    return 0;
  }
  const ratio = Math.min(1, Math.max(0, (x - left) / width));
  return Math.round(ratio * durationMs);
}

export const SEEK_STEP_MS = 10_000;

/** `positionMs` moved by `deltaMs`, clamped to the track. */
export function applySeekDelta(positionMs: number, deltaMs: number, durationMs: number): number {
  const max = durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY;
  return Math.round(Math.min(max, Math.max(0, positionMs + deltaMs)));
}

/** Double-tap seek direction by tap position: left half goes back, right half forward. */
export function doubleTapSeekDelta(x: number, left: number, width: number): number {
  return x - left < width / 2 ? -SEEK_STEP_MS : SEEK_STEP_MS;
}

export const ART_SWIPE_THRESHOLD = 56;

/** `next` for a left swipe, `prev` for a right swipe, else null (too short or mostly vertical). */
export function classifyArtSwipe(dx: number, dy: number): 'next' | 'prev' | null {
  if (Math.abs(dx) < ART_SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy) * 1.5) {
    return null;
  }
  return dx < 0 ? 'next' : 'prev';
}

export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_DIST = 48;

export interface TapPoint {
  t: number;
  x: number;
  y: number;
}

/** True when `tap` is the second half of a double tap that started at `prev`. */
export function isDoubleTap(prev: TapPoint | null, tap: TapPoint): boolean {
  if (!prev) {
    return false;
  }
  return (
    tap.t - prev.t <= DOUBLE_TAP_MS && Math.abs(tap.x - prev.x) <= DOUBLE_TAP_DIST && Math.abs(tap.y - prev.y) <= DOUBLE_TAP_DIST
  );
}

/** "-2:19" style remaining time. */
export function formatRemainingMs(positionMs: number, durationMs: number): string {
  if (!(durationMs > 0)) {
    return '-:--';
  }
  const secs = Math.max(0, Math.round((durationMs - positionMs) / 1000));
  return `-${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

export interface QueueSummary {
  /** Tracks after the current one (all tracks when nothing is current). */
  left: number;
  /** Time left including the rest of the current track. */
  remainingMs: number;
}

export function summarizeQueue(queue: Track[], currentIndex: number | null, positionMs = 0): QueueSummary {
  const start = currentIndex === null ? 0 : currentIndex + 1;
  const upcoming = queue.slice(start);
  let remainingMs = upcoming.reduce((sum, t) => sum + (t.durationMs || 0), 0);
  if (currentIndex !== null && queue[currentIndex]) {
    remainingMs += Math.max(0, (queue[currentIndex].durationMs || 0) - positionMs);
  }
  return { left: upcoming.length, remainingMs };
}

/** "34 min remaining" / "1 h 05 min remaining". */
export function formatRemainingLong(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins >= 60) {
    return `${Math.floor(mins / 60)} h ${String(mins % 60).padStart(2, '0')} min remaining`;
  }
  return `${mins} min remaining`;
}

/**
 * Target index for "play next" on the track at `index`: right after the current one.
 * Null when it already is next (or is the current track).
 */
export function playNextTarget(index: number, currentIndex: number | null): number | null {
  if (currentIndex === null) {
    return index === 0 ? null : 0;
  }
  if (index === currentIndex || index === currentIndex + 1) {
    return null;
  }
  // Moving a played track forward shifts the current one back by one.
  return index > currentIndex ? currentIndex + 1 : currentIndex;
}

/** Row the dragged item would land on after moving `dy` pixels, clamped to [min, max]. */
export function dragTargetIndex(from: number, dy: number, rowHeight: number, min: number, max: number): number {
  if (!(rowHeight > 0)) {
    return from;
  }
  return Math.min(max, Math.max(min, from + Math.round(dy / rowHeight)));
}

export interface RowRect {
  top: number;
  bottom: number;
}

/**
 * Final queue index for a played track dropped at pointer `y` over the Up next rows (`rects`, in order,
 * the first one being queue index `firstIndex`). Dropping in the upper half of a row puts it before that
 * row, otherwise after it; below every row means the end. Null when above the list or nothing is listed.
 * The result is the `to` of a reorder (from < current), so it is always >= firstIndex - 1 (= the current track's
 * index after the move, i.e. "play next").
 */
export function playedDropIndex(rects: RowRect[], y: number, firstIndex: number): number | null {
  if (rects.length === 0 || y < rects[0].top) {
    return null;
  }
  for (let k = 0; k < rects.length; k++) {
    if (y < (rects[k].top + rects[k].bottom) / 2) {
      return firstIndex + k - 1;
    }
  }
  return firstIndex + rects.length - 1;
}

/** Vertical shift (in rows) of row `i` while `from` is dragged over `to`. */
export function dragShiftRows(i: number, from: number, to: number): number {
  if (i === from || from === to) {
    return 0;
  }
  if (from < to && i > from && i <= to) {
    return -1;
  }
  if (from > to && i >= to && i < from) {
    return 1;
  }
  return 0;
}

/** Where a removed track goes back after Undo: its old index, clamped to the new queue length. */
export function undoInsertIndex(removedIndex: number, queueLengthAfterReAdd: number): number {
  return Math.max(0, Math.min(removedIndex, queueLengthAfterReAdd - 1));
}

export const ROW_SWIPE_THRESHOLD = 80;
export const ROW_SWIPE_MAX = 120;

/** Horizontal row swipe: left removes, right plays next. */
export function clampRowSwipe(dx: number): number {
  return Math.max(-ROW_SWIPE_MAX, Math.min(ROW_SWIPE_MAX, dx));
}

export function rowSwipeAction(dx: number): 'remove' | 'playNext' | null {
  if (dx <= -ROW_SWIPE_THRESHOLD) {
    return 'remove';
  }
  if (dx >= ROW_SWIPE_THRESHOLD) {
    return 'playNext';
  }
  return null;
}

export const LONG_PRESS_MS = 450;
export const LONG_PRESS_SLOP = 10;

/** A press that moves farther than the slop is a scroll/drag, not a long press. */
export function exceedsLongPressSlop(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > LONG_PRESS_SLOP;
}
