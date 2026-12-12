import { useEffect } from 'react';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

export function wakeLockSupported(): boolean {
  return typeof navigator !== 'undefined' && 'wakeLock' in navigator;
}

/**
 * Holds a screen wake lock while `enabled`. The browser drops it when the page is hidden, so it is
 * re-requested on return. Does nothing where the Wake Lock API is missing or refuses.
 */
export function useWakeLock(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !wakeLockSupported()) {
      return;
    }
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const request = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } };
        const s = await nav.wakeLock.request('screen');
        if (cancelled) {
          void s.release().catch(() => {});
        } else {
          sentinel = s;
        }
      } catch {
        // Denied (battery saver, unsupported WebView): the screen just times out normally.
      }
    };
    const onVisible = () => {
      if (!document.hidden) {
        void request();
      }
    };
    void request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => {});
      sentinel = null;
    };
  }, [enabled]);
}
