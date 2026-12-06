import { describe, expect, it } from 'vitest';
import { driftCorrection } from '../TrackVideo';

describe('driftCorrection', () => {
  it('hard seeks when far off', () => {
    expect(driftCorrection(10, 12, 1)).toEqual({ seekTo: 12, rate: 1 });
  });
  it('nudges rate when slightly off, in the right direction', () => {
    expect(driftCorrection(12.2, 12, 1).rate).toBeLessThan(1);
    expect(driftCorrection(11.8, 12, 1).rate).toBeGreaterThan(1);
  });
  it('keeps the base speed when in sync', () => {
    expect(driftCorrection(12.02, 12, 1.5)).toEqual({ rate: 1.5 });
  });
});
