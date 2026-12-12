import { useMemo, useRef, useState } from 'react';
import { applySeekDelta, generateWaveform, playedBars, seekFromPointer, WAVE_BARS } from './uiMath';

interface WaveformProps {
  trackId?: string;
  positionMs: number;
  durationMs: number;
  disabled?: boolean;
  onSeek: (ms: number) => void;
  /** Called while scrubbing so the parent can show the scrub time. */
  onScrub?: (ms: number | null) => void;
  /** Height utility class; defaults to the phone size. */
  heightClass?: string;
}

/**
 * Seek bar drawn as waveform bars. The bar heights are decorative (derived from the track id);
 * position, scrubbing and keyboard seeking are exact.
 */
export function Waveform({ trackId, positionMs, durationMs, disabled, onSeek, onScrub, heightClass = 'h-9' }: WaveformProps) {
  const bars = useMemo(() => generateWaveform(trackId ?? '', WAVE_BARS), [trackId]);
  const ref = useRef<HTMLDivElement>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = scrub ?? positionMs;
  const played = playedBars(shown, durationMs, bars.length);

  const posAt = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    return r ? seekFromPointer(clientX, r.left, r.width, durationMs) : 0;
  };
  const update = (v: number | null) => {
    setScrub(v);
    onScrub?.(v);
  };

  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Seek playback position"
      aria-valuemin={0}
      aria-valuemax={durationMs || 0}
      aria-valuenow={Math.round(shown)}
      aria-disabled={disabled || undefined}
      className={`flex ${heightClass} w-full cursor-pointer items-center gap-[2px] outline-none focus-visible:ring-1 focus-visible:ring-[#D4AF6A]`}
      style={{ touchAction: 'none', opacity: disabled ? 0.4 : 1 }}
      onPointerDown={(e) => {
        if (disabled || !durationMs) return;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        update(posAt(e.clientX));
      }}
      onPointerMove={(e) => {
        if (scrub !== null) update(posAt(e.clientX));
      }}
      onPointerUp={(e) => {
        if (scrub !== null) {
          onSeek(posAt(e.clientX));
          update(null);
        }
      }}
      onPointerCancel={() => update(null)}
      onKeyDown={(e) => {
        if (disabled || !durationMs) return;
        const step = e.key === 'ArrowRight' ? 5000 : e.key === 'ArrowLeft' ? -5000 : 0;
        if (step) {
          e.preventDefault();
          onSeek(applySeekDelta(positionMs, step, durationMs));
        }
      }}
    >
      {bars.map((h, i) => (
        <i
          key={i}
          aria-hidden="true"
          className="block min-h-[3px] flex-1 rounded-[2px]"
          style={{
            height: `${Math.round(h * 100)}%`,
            background: i < played ? '#D4AF6A' : 'rgba(244, 241, 234, 0.16)',
          }}
        />
      ))}
    </div>
  );
}
