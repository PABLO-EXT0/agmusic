import { create } from 'zustand';
import {
  isTauriRuntime,
  remoteCreatePairing,
  remoteListDevices,
  remoteRevokeDevice,
  remoteSetEnabled,
  remoteStatus,
} from '../services/tauri';
import type { RemoteDevice, RemotePairingInfo, RemoteStatus } from '../types';
import { toErrorMessage } from './utils';

// Device-local: the remote server state lives in the desktop's own SQLite settings
// (`remote_enabled`) and is intentionally NOT part of SYNCABLE_SETTING_KEYS.

interface RemoteStoreState {
  status: RemoteStatus | null;
  devices: RemoteDevice[];
  pairing: RemotePairingInfo | null;
  /** Epoch ms at which the current pairing code expires. */
  pairingExpiresAt: number | null;
  loading: boolean;
  error: string | null;

  refresh: () => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  createPairing: () => Promise<RemotePairingInfo | null>;
  clearPairing: () => void;
  revokeDevice: (id: string) => Promise<void>;
}

/** Zustand store for the desktop Settings > Remote Control section. */
export const useRemoteStore = create<RemoteStoreState>((set, get) => ({
  status: null,
  devices: [],
  pairing: null,
  pairingExpiresAt: null,
  loading: false,
  error: null,

  refresh: async () => {
    if (!isTauriRuntime()) {
      return;
    }
    try {
      const [status, devices] = await Promise.all([remoteStatus(), remoteListDevices()]);
      set({ status, devices, error: null });
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },

  setEnabled: async (enabled) => {
    set({ loading: true, error: null });
    try {
      const status = await remoteSetEnabled(enabled);
      set({ status, pairing: enabled ? get().pairing : null });
      await get().refresh();
    } catch (err) {
      set({ error: toErrorMessage(err) });
    } finally {
      set({ loading: false });
    }
  },

  createPairing: async () => {
    set({ error: null });
    try {
      const pairing = await remoteCreatePairing();
      set({ pairing, pairingExpiresAt: Date.now() + pairing.expiresInSecs * 1000 });
      return pairing;
    } catch (err) {
      set({ error: toErrorMessage(err) });
      return null;
    }
  },

  clearPairing: () => set({ pairing: null, pairingExpiresAt: null }),

  revokeDevice: async (id) => {
    try {
      await remoteRevokeDevice(id);
      set((s) => ({ devices: s.devices.filter((d) => d.id !== id), error: null }));
    } catch (err) {
      set({ error: toErrorMessage(err) });
    }
  },
}));
