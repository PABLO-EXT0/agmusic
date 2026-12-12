import { triggerHaptic } from '../../utils/haptics';

type Pulse = 'tap' | 'play' | 'skip' | 'sheet' | 'remove';

/** Short vibration patterns for remote actions. Silent where vibration is unsupported. */
const PATTERNS: Record<Pulse, number | number[]> = {
  tap: 10,
  play: 18,
  skip: 12,
  sheet: 14,
  remove: [10, 40, 10],
};

export function remoteHaptic(kind: Pulse): void {
  const pattern = PATTERNS[kind];
  if (Array.isArray(pattern)) {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Vibration blocked.
      }
    }
    return;
  }
  triggerHaptic(pattern > 12 ? 'medium' : 'light');
}
