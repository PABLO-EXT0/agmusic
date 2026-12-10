import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/tauri', () => ({
  isTauriRuntime: vi.fn(() => true),
  remoteStatus: vi.fn(),
  remoteListDevices: vi.fn(),
  remoteSetEnabled: vi.fn(),
  remoteCreatePairing: vi.fn(),
  remoteRevokeDevice: vi.fn(),
}));

import * as tauri from '../../services/tauri';
import { useRemoteStore } from '../useRemoteStore';

const status = { enabled: true, running: true, port: 47821, addresses: ['192.168.1.5'], serverName: 'pc' };

describe('useRemoteStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useRemoteStore.setState({ status: null, devices: [], pairing: null, pairingExpiresAt: null, error: null });
  });

  it('refreshes status and devices', async () => {
    vi.mocked(tauri.remoteStatus).mockResolvedValue(status);
    vi.mocked(tauri.remoteListDevices).mockResolvedValue([
      { id: 'd1', name: 'Pixel', createdAt: 1, lastSeen: null },
    ]);
    await useRemoteStore.getState().refresh();
    expect(useRemoteStore.getState().status?.port).toBe(47821);
    expect(useRemoteStore.getState().devices).toHaveLength(1);
  });

  it('creates a pairing with an expiry and revokes a device', async () => {
    vi.mocked(tauri.remoteCreatePairing).mockResolvedValue({
      code: 'ABCD2345', expiresInSecs: 120, port: 47821, addresses: [], serverName: 'pc', payload: '{}',
    });
    const before = Date.now();
    await useRemoteStore.getState().createPairing();
    const exp = useRemoteStore.getState().pairingExpiresAt ?? 0;
    expect(exp).toBeGreaterThanOrEqual(before + 120_000);

    useRemoteStore.setState({ devices: [{ id: 'd1', name: 'P', createdAt: 1, lastSeen: null }] });
    vi.mocked(tauri.remoteRevokeDevice).mockResolvedValue(true);
    await useRemoteStore.getState().revokeDevice('d1');
    expect(useRemoteStore.getState().devices).toHaveLength(0);
  });

  it('surfaces errors when enabling fails', async () => {
    vi.mocked(tauri.remoteSetEnabled).mockRejectedValue(new Error('bind failed'));
    await useRemoteStore.getState().setEnabled(true);
    expect(useRemoteStore.getState().error).toContain('bind failed');
    expect(useRemoteStore.getState().loading).toBe(false);
  });
});
