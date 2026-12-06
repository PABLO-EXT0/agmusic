/** Triggers a subtle device vibration on supported platforms without throwing on unsupported targets. */
export function triggerHaptic(style: 'light' | 'medium' = 'light'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return;
  }
  try {
    navigator.vibrate(style === 'medium' ? 18 : 10);
  } catch {
    // Ignore environments where vibration permission is blocked or unavailable.
  }
}
