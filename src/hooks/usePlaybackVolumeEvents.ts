import { useEffect } from 'react';
import { isTauriRuntime, listenTauriEvent } from '../services/tauri';
import { usePlayerStore } from '../stores/usePlayerStore';

/** Applies a backend volume change (e.g. from the phone remote) to the player store. */
export function applyBackendVolume(volume: number): void {
  if (!Number.isFinite(volume)) {
    return;
  }
  const clamped = Math.min(1, Math.max(0, volume));
  usePlayerStore.setState((state) =>
    state.playback.volume === clamped
      ? state
      : { playback: { ...state.playback, volume: clamped } },
  );
}

/** Keeps the desktop volume slider in sync when the backend volume changes outside the UI. */
export function usePlaybackVolumeEvents(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) {
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenTauriEvent<number>('playback-volume-changed', applyBackendVolume).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [enabled]);
}
