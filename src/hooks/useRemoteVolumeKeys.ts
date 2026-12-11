import { useEffect } from 'react';
import { setRemoteVolumeKeyCapture } from '../services/remoteNative';
import { useRemoteControlStore } from '../stores/useRemoteControlStore';

/** Step per hardware key press (fraction of full volume). */
export const VOLUME_KEY_STEP = 0.05;

declare global {
  interface Window {
    /** Called by the Android activity with +1 (volume up) or -1 (volume down). */
    __agmusicVolumeKey?: (direction: number) => boolean;
  }
}

/**
 * While `active` and connected, the phone's hardware volume keys change the desktop volume via
 * `volume_step`. The Android activity (MainActivity.kt) consumes the keys only while capture is on,
 * so the phone's own volume works normally when the desktop is unreachable. No-op elsewhere.
 */
export function useRemoteVolumeKeys(active: boolean): void {
  const connected = useRemoteControlStore((s) => s.status === 'connected');
  useEffect(() => {
    if (!active || !connected || typeof window === 'undefined') {
      return;
    }
    window.__agmusicVolumeKey = (direction: number) => {
      void useRemoteControlStore
        .getState()
        .volumeStep(direction > 0 ? VOLUME_KEY_STEP : -VOLUME_KEY_STEP);
      return true;
    };
    setRemoteVolumeKeyCapture(true);
    // MainActivity releases capture on pause/stop; re-assert it when the app is foregrounded again.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setRemoteVolumeKeyCapture(true);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      setRemoteVolumeKeyCapture(false);
      delete window.__agmusicVolumeKey;
    };
  }, [active, connected]);
}
