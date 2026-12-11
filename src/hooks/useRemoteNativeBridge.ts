import { useEffect } from 'react';
import { installRemoteNativeCommands, publishRemoteNativeState } from '../services/remoteNative';
import { useRemoteControlStore } from '../stores/useRemoteControlStore';

/** Mirrors the desktop's now-playing state to the Android notification/widget and routes their buttons back. */
export function useRemoteNativeBridge(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      publishRemoteNativeState({ connected: false, host: '', title: '', artist: '', playing: false });
      return;
    }
    const push = () => {
      const s = useRemoteControlStore.getState();
      const track = s.snapshot?.playback.currentTrack;
      publishRemoteNativeState({
        connected: s.status === 'connected',
        host: s.serverName ?? s.hosts.find((h) => h.id === s.activeHostId)?.name ?? '',
        title: track?.title ?? '',
        artist: track?.artists.join(', ') ?? '',
        playing: s.snapshot?.playback.status === 'playing',
      });
    };
    push();
    const unsub = useRemoteControlStore.subscribe(push);
    const uninstall = installRemoteNativeCommands({
      toggle: () => useRemoteControlStore.getState().toggle(),
      next: () => useRemoteControlStore.getState().next(),
      prev: () => useRemoteControlStore.getState().prev(),
    });
    return () => {
      unsub();
      uninstall();
    };
  }, [enabled]);
}
