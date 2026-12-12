import { describe, expect, it } from 'vitest';
import type { Track } from '../../../types';
import {
  playedDropIndex,
  applySeekDelta,
  classifyArtSwipe,
  clampRowSwipe,
  doubleTapSeekDelta,
  dragShiftRows,
  dragTargetIndex,
  exceedsLongPressSlop,
  formatRemainingLong,
  formatRemainingMs,
  generateWaveform,
  isDoubleTap,
  playedBars,
  playNextTarget,
  rowSwipeAction,
  seekFromPointer,
  summarizeQueue,
  undoInsertIndex,
  WAVE_BARS,
} from '../uiMath';

const trk = (id: string, secs: number): Track => ({ id, pluginId: 'p', title: id, artists: [], durationMs: secs * 1000 });

describe('generateWaveform', () => {
  it('is deterministic per track id and differs between ids', () => {
    expect(generateWaveform('abc')).toEqual(generateWaveform('abc'));
    expect(generateWaveform('abc')).not.toEqual(generateWaveform('abd'));
  });
  it('returns the requested count with heights in range', () => {
    const bars = generateWaveform('x', 40);
    expect(bars).toHaveLength(40);
    expect(generateWaveform('x')).toHaveLength(WAVE_BARS);
    for (const h of bars) {
      expect(h).toBeGreaterThanOrEqual(0.14);
      expect(h).toBeLessThanOrEqual(1);
    }
  });
  it('handles an empty seed and tiny counts', () => {
    expect(generateWaveform('', 1)).toHaveLength(1);
    expect(generateWaveform('', 0)).toHaveLength(1);
  });
});

describe('seek math', () => {
  it('maps a pointer to a position, clamped to the bar', () => {
    expect(seekFromPointer(150, 50, 200, 100_000)).toBe(50_000);
    expect(seekFromPointer(0, 50, 200, 100_000)).toBe(0);
    expect(seekFromPointer(999, 50, 200, 100_000)).toBe(100_000);
    expect(seekFromPointer(10, 0, 0, 100_000)).toBe(0);
    expect(seekFromPointer(10, 0, 100, 0)).toBe(0);
  });
  it('counts played bars', () => {
    expect(playedBars(50_000, 100_000, 56)).toBe(28);
    expect(playedBars(0, 0, 56)).toBe(0);
    expect(playedBars(200_000, 100_000, 56)).toBe(56);
  });
  it('applies +-10s deltas within the track', () => {
    expect(applySeekDelta(5000, -10_000, 100_000)).toBe(0);
    expect(applySeekDelta(95_000, 10_000, 100_000)).toBe(100_000);
    expect(applySeekDelta(30_000, 10_000, 100_000)).toBe(40_000);
  });
  it('picks direction by tapped half', () => {
    expect(doubleTapSeekDelta(40, 0, 200)).toBe(-10_000);
    expect(doubleTapSeekDelta(160, 0, 200)).toBe(10_000);
  });
  it('formats remaining time', () => {
    expect(formatRemainingMs(84_000, 223_000)).toBe('-2:19');
    expect(formatRemainingMs(0, 0)).toBe('-:--');
    expect(formatRemainingMs(300_000, 223_000)).toBe('-0:00');
  });
});

describe('art gestures', () => {
  it('swipe left is next, right is prev, short or vertical is nothing', () => {
    expect(classifyArtSwipe(-80, 5)).toBe('next');
    expect(classifyArtSwipe(80, -5)).toBe('prev');
    expect(classifyArtSwipe(-30, 0)).toBeNull();
    expect(classifyArtSwipe(-60, 80)).toBeNull();
  });
  it('detects double taps by time and distance', () => {
    const a = { t: 1000, x: 100, y: 100 };
    expect(isDoubleTap(a, { t: 1200, x: 110, y: 105 })).toBe(true);
    expect(isDoubleTap(a, { t: 1500, x: 100, y: 100 })).toBe(false);
    expect(isDoubleTap(a, { t: 1100, x: 300, y: 100 })).toBe(false);
    expect(isDoubleTap(null, a)).toBe(false);
  });
});

describe('queue math', () => {
  it('summarizes tracks left and time remaining', () => {
    const q = [trk('a', 100), trk('b', 200), trk('c', 300)];
    expect(summarizeQueue(q, 0, 40_000)).toEqual({ left: 2, remainingMs: 560_000 });
    expect(summarizeQueue(q, null)).toEqual({ left: 3, remainingMs: 600_000 });
    expect(formatRemainingLong(34 * 60_000)).toBe('34 min remaining');
    expect(formatRemainingLong(65 * 60_000)).toBe('1 h 05 min remaining');
  });
  it('plans play-next moves', () => {
    expect(playNextTarget(5, 2)).toBe(3);
    expect(playNextTarget(3, 2)).toBeNull();
    expect(playNextTarget(2, 2)).toBeNull();
    expect(playNextTarget(0, 2)).toBe(2);
    expect(playNextTarget(4, null)).toBe(0);
  });
  it('maps drag distance to a clamped row and shifts neighbours', () => {
    expect(dragTargetIndex(3, 130, 60, 2, 8)).toBe(5);
    expect(dragTargetIndex(3, -500, 60, 2, 8)).toBe(2);
    expect(dragTargetIndex(3, 500, 60, 2, 8)).toBe(8);
    expect(dragShiftRows(4, 3, 5)).toBe(-1);
    expect(dragShiftRows(5, 3, 5)).toBe(-1);
    expect(dragShiftRows(6, 3, 5)).toBe(0);
    expect(dragShiftRows(4, 6, 4)).toBe(1);
    expect(dragShiftRows(6, 6, 4)).toBe(0);
  });
  it('re-inserts at the same index, clamped (undo remove)', () => {
    expect(undoInsertIndex(3, 10)).toBe(3);
    expect(undoInsertIndex(9, 5)).toBe(4);
    expect(undoInsertIndex(0, 1)).toBe(0);
  });
  it('row swipe: left removes, right plays next', () => {
    expect(rowSwipeAction(-90)).toBe('remove');
    expect(rowSwipeAction(90)).toBe('playNext');
    expect(rowSwipeAction(-30)).toBeNull();
    expect(clampRowSwipe(500)).toBe(120);
    expect(clampRowSwipe(-500)).toBe(-120);
  });
  it('long press slop', () => {
    expect(exceedsLongPressSlop(3, 4)).toBe(false);
    expect(exceedsLongPressSlop(10, 10)).toBe(true);
  });
});

describe('playedDropIndex', () => {
  const rects = [
    { top: 100, bottom: 150 },
    { top: 150, bottom: 200 },
    { top: 200, bottom: 250 },
  ];
  it('returns null above the list or when empty', () => {
    expect(playedDropIndex(rects, 99, 5)).toBeNull();
    expect(playedDropIndex([], 120, 5)).toBeNull();
  });
  it('drops before a row in its upper half (play next for the first row)', () => {
    expect(playedDropIndex(rects, 110, 5)).toBe(4);
    expect(playedDropIndex(rects, 160, 5)).toBe(5);
  });
  it('drops after a row in its lower half and at the end', () => {
    expect(playedDropIndex(rects, 140, 5)).toBe(5);
    expect(playedDropIndex(rects, 240, 5)).toBe(7);
    expect(playedDropIndex(rects, 999, 5)).toBe(7);
  });
});
