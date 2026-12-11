import { describe, expect, it } from 'vitest';
import { currentLyricIndex, formatSleepTimer } from '../remoteUi';

const lines = [
  { timeMs: 1000, text: 'a' },
  { timeMs: 5000, text: 'b' },
  { timeMs: 9000, text: 'c' },
];

describe('currentLyricIndex', () => {
  it('is -1 before the first line', () => {
    expect(currentLyricIndex(lines, 0)).toBe(-1);
    expect(currentLyricIndex([], 100)).toBe(-1);
  });
  it('picks the last line that has started', () => {
    expect(currentLyricIndex(lines, 1000)).toBe(0);
    expect(currentLyricIndex(lines, 4999)).toBe(0);
    expect(currentLyricIndex(lines, 5000)).toBe(1);
    expect(currentLyricIndex(lines, 99999)).toBe(2);
  });
});

describe('formatSleepTimer', () => {
  it('handles off, end of track and countdowns', () => {
    expect(formatSleepTimer(null)).toBeNull();
    expect(formatSleepTimer({ mode: 'off' })).toBeNull();
    expect(formatSleepTimer({ mode: 'endOfTrack' })).toBe('End of track');
    expect(formatSleepTimer({ mode: { minutes: 30 }, remainingSeconds: 125 })).toBe('2:05 left');
    expect(formatSleepTimer({ mode: { minutes: 90 }, remainingSeconds: 5400 })).toBe('1h 30m left');
    expect(formatSleepTimer({ mode: { minutes: 5 } })).toBe('5:00 left');
  });
});
