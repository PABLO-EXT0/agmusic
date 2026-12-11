import type { LyricLine, SleepTimerState } from '../../types';

/** Index of the lyric line active at `positionMs` (last line whose time has passed), or -1 before the first. */
export function currentLyricIndex(lines: LyricLine[], positionMs: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** Human label for the sleep timer, or null when it is off. */
export function formatSleepTimer(timer: SleepTimerState | null | undefined): string | null {
  if (!timer || timer.mode === 'off') {
    return null;
  }
  if (timer.mode === 'endOfTrack') {
    return 'End of track';
  }
  const secs = Math.max(0, timer.remainingSeconds ?? timer.mode.minutes * 60);
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return m >= 60
    ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m left`
    : `${m}:${String(s).padStart(2, '0')} left`;
}
