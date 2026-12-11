/**
 * Bridge to the Android layer (MainActivity.kt) for the lock-screen / notification controls and the
 * home-screen widget. Android exposes `window.VesperRemoteNative.update(json)`; native buttons call
 * `window.__agmusicRemoteCommand(name)`. Both are no-ops outside the Android WebView.
 */

export type RemoteNativeCommand = 'toggle' | 'next' | 'prev';

export interface RemoteNativeState {
  /** False hides the notification and shows "Desktop offline" in the widget. */
  connected: boolean;
  host: string;
  title: string;
  artist: string;
  playing: boolean;
}

interface NativeBridge {
  update: (json: string) => void;
  setCaptureVolumeKeys: (capture: boolean) => void;
}

declare global {
  interface Window {
    VesperRemoteNative?: NativeBridge;
    __agmusicRemoteCommand?: (name: string) => boolean;
  }
}

export function publishRemoteNativeState(state: RemoteNativeState): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.VesperRemoteNative?.update(JSON.stringify(state));
  } catch {
    // native bridge unavailable
  }
}

/** Registers the handler native buttons call; returns an unregister function. */
export function installRemoteNativeCommands(
  run: Record<RemoteNativeCommand, () => unknown>,
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const handler = (name: string): boolean => {
    if (name === 'toggle' || name === 'next' || name === 'prev') {
      void run[name]();
      return true;
    }
    return false;
  };
  window.__agmusicRemoteCommand = handler;
  return () => {
    if (window.__agmusicRemoteCommand === handler) {
      delete window.__agmusicRemoteCommand;
    }
  };
}

/** Asks the Android activity to consume (or release) the hardware volume keys and forward them to JS. */
export function setRemoteVolumeKeyCapture(capture: boolean): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.VesperRemoteNative?.setCaptureVolumeKeys(capture);
  } catch {
    // native bridge unavailable
  }
}
