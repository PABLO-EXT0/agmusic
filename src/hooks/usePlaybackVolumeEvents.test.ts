import { beforeEach, describe, expect, it } from 'vitest';
import { usePlayerStore } from '../stores/usePlayerStore';
import { applyBackendVolume } from './usePlaybackVolumeEvents';

describe('applyBackendVolume', () => {
  beforeEach(() => {
    usePlayerStore.setState((s) => ({ playback: { ...s.playback, volume: 1 } }));
  });

  it('updates the slider volume from a backend event', () => {
    applyBackendVolume(0.35);
    expect(usePlayerStore.getState().playback.volume).toBe(0.35);
  });

  it('clamps and ignores non-finite values', () => {
    applyBackendVolume(7);
    expect(usePlayerStore.getState().playback.volume).toBe(1);
    applyBackendVolume(-1);
    expect(usePlayerStore.getState().playback.volume).toBe(0);
    applyBackendVolume(Number.NaN);
    expect(usePlayerStore.getState().playback.volume).toBe(0);
  });

  it('keeps the same state object when the volume is unchanged', () => {
    const before = usePlayerStore.getState();
    applyBackendVolume(1);
    expect(usePlayerStore.getState()).toBe(before);
  });
});
