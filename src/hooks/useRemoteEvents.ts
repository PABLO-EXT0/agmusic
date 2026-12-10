import { useEffect } from 'react';
import { isTauriRuntime, listenTauriEvent } from '../services/tauri';
import { useRemoteStore } from '../stores/useRemoteStore';
import { useToastStore } from '../stores/useToastStore';
import type { RemoteDeviceEvent } from '../types';

/** Shows toasts for phones pairing/connecting to the desktop remote server. Desktop only. */
export function useRemoteEvents(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) {
      return;
    }
    let disposed = false;
    const unlisten: Array<() => void> = [];
    const register = (event: string, message: (name: string) => string, refresh: boolean) => {
      void listenTauriEvent<RemoteDeviceEvent>(event, (payload) => {
        useToastStore.getState().showToast(message(payload.name));
        if (refresh) {
          void useRemoteStore.getState().refresh();
          useRemoteStore.getState().clearPairing();
        }
      }).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten.push(fn);
        }
      });
    };
    register('remote-device-paired', (n) => `${n} paired as a remote`, true);
    register('remote-device-connected', (n) => `${n} connected as a remote`, false);
    return () => {
      disposed = true;
      unlisten.forEach((fn) => fn());
    };
  }, [enabled]);
}
